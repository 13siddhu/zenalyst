import { pool } from '../db/pool.js';
import { STANDARD_TDS_RATES, matchWithTds, isDigitTransposition } from './tdsHelper.js';
import { extractBankPartySegment, resolvePartyId, tokenizeParty } from '../ingest/partyMatcher.js';

const NON_SAP_KEYWORDS = ['SALARY', 'GST', 'RENT', 'LOAN', 'INTEREST', 'CHARGES'];

function daysBetween(dateA, dateB) {
  const a = new Date(dateA).getTime();
  const b = new Date(dateB).getTime();
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function toNum(val) {
  return Number(val) || 0;
}

function refsOverlap(refsA, refsB) {
  if (!Array.isArray(refsA) || !Array.isArray(refsB) || refsA.length === 0 || refsB.length === 0) {
    return false;
  }
  const setB = new Set(refsB);
  return refsA.some((r) => setB.has(r));
}

function matchingKeyword(textA, textB) {
  const upA = String(textA || '').toUpperCase();
  const upB = String(textB || '').toUpperCase();
  return NON_SAP_KEYWORDS.some((kw) => upA.includes(kw) && upB.includes(kw));
}

function findSubsetSum(items, target, minSize, maxSize, getVal) {
  const results = [];
  function backtrack(start, chosen, currentSum) {
    if (results.length > 1) return; // Stop early if ambiguous
    if (chosen.length >= minSize && chosen.length <= maxSize) {
      if (Math.abs(currentSum - target) <= 2.0) {
        results.push([...chosen]);
        return;
      }
    }
    if (chosen.length >= maxSize) return;
    for (let i = start; i < items.length; i++) {
      const val = getVal(items[i]);
      if (currentSum + val > target + 2.0) continue;
      chosen.push(items[i]);
      backtrack(i + 1, chosen, currentSum + val);
      chosen.pop();
    }
  }
  backtrack(0, [], 0);
  return results.length === 1 ? results[0] : null;
}

/**
 * Runs deterministic 3-way reconciliation across SAP, Tally, and Bank records.
 * @param {{ rulesPath?: string }} [options]
 */
export async function runReconciliation(_options = {}) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE TABLE reconciliation_links, reconciliation_exceptions RESTART IDENTITY;');

    const { rows: sapParties } = await client.query(
      `SELECT party_id, canonical_name, normalized_key, party_type
       FROM parties WHERE party_type IN ('customer', 'vendor')`
    );

    const { rows: sapRows } = await client.query(
      `SELECT document_no, document_type, party_id, normalized_ref, posting_date,
              net_amount, gross_amount, fiscal_month
       FROM sap_invoices ORDER BY posting_date, document_no`
    );

    const { rows: tallyRows } = await client.query(
      `SELECT voucher_no, voucher_type, voucher_date, party_id, raw_party_ledger,
              narration, extracted_refs, direction, amount, fiscal_month
       FROM tally_vouchers ORDER BY voucher_date, voucher_no`
    );

    const { rows: bankRows } = await client.query(
      `SELECT txn_id, txn_date, description, bank_ref_no, extracted_refs,
              direction, amount, fiscal_month
       FROM bank_transactions ORDER BY txn_date, txn_id`
    );

    const sapRemaining = new Map(sapRows.map((s) => [s.document_no, toNum(s.gross_amount)]));
    const tallyRemaining = new Map(tallyRows.map((t) => [t.voucher_no, toNum(t.amount)]));
    const tallyBankLinked = new Set();
    const bankLinked = new Set();
    const exceptionRecords = new Set(); // "source:id"
    const excludedTally = new Set();
    const learnedTdsRate = new Map(); // party_id -> rate
    const linksToInsert = [];
    const exceptionsToInsert = [];

    function addException(source, recordId, exceptionType, note) {
      const key = `${source}:${recordId}`;
      if (exceptionRecords.has(key)) return;
      exceptionRecords.add(key);
      exceptionsToInsert.push({ source, recordId, exceptionType, note });
    }

    // 1. Duplicate Tally Voucher Detection
    const tallyGroups = new Map();
    for (const t of tallyRows) {
      const key = `${t.party_id || ''}|${t.direction}|${toNum(t.amount).toFixed(2)}`;
      if (!tallyGroups.has(key)) tallyGroups.set(key, []);
      tallyGroups.get(key).push(t);
    }

    for (const group of tallyGroups.values()) {
      if (group.length < 2) continue;
      for (let i = 1; i < group.length; i++) {
        const earlier = group[i - 1];
        const later = group[i];
        if (Math.abs(daysBetween(earlier.voucher_date, later.voucher_date)) <= 2) {
          const amt = toNum(later.amount);
          const matchingSap = sapRows.filter(
            (s) =>
              s.party_id === later.party_id &&
              ((later.direction === 'in' && s.document_type === 'Sales') ||
                (later.direction === 'out' && s.document_type === 'Purchase')) &&
              Math.abs(toNum(s.gross_amount) - amt) <= 2.0
          );
          const matchingBank = bankRows.filter(
            (b) =>
              b.direction === later.direction &&
              Math.abs(toNum(b.amount) - amt) <= 2.0 &&
              Math.abs(daysBetween(later.voucher_date, b.txn_date)) <= 5
          );
          if (matchingSap.length < 2 && matchingBank.length < 2) {
            excludedTally.add(later.voucher_no);
            addException(
              'tally',
              later.voucher_no,
              'duplicate',
              `Same payment/receipt entered twice (see ${earlier.voucher_no})`
            );
          }
        }
      }
    }

    const activeTally = tallyRows.filter((t) => !excludedTally.has(t.voucher_no));

    // 2. Stage A: SAP Invoices <-> Tally Vouchers
    // Pass A1: Exact Reference
    for (const t of activeTally) {
      const refs = Array.isArray(t.extracted_refs) ? t.extracted_refs : [];
      if (refs.length === 0) continue;
      const expectedDocType = t.direction === 'in' ? 'Sales' : 'Purchase';

      const matchedSaps = sapRows.filter(
        (s) =>
          s.document_type === expectedDocType &&
          s.normalized_ref &&
          refs.includes(s.normalized_ref) &&
          (sapRemaining.get(s.document_no) || 0) > 0.01
      );

      for (const s of matchedSaps) {
        const tRem = tallyRemaining.get(t.voucher_no) || 0;
        const sRem = sapRemaining.get(s.document_no) || 0;
        if (tRem <= 0.01 || sRem <= 0.01) break;

        const netAmt = toNum(s.net_amount);
        const grossAmt = toNum(s.gross_amount);
        const tdsCheck = matchWithTds(netAmt, grossAmt, tRem, learnedTdsRate.get(s.party_id) ?? null);

        // If reference points to an invoice whose amount doesn't match via TDS,
        // check if another open invoice for the same party matches via TDS (mistyped ref).
        if (!tdsCheck.matched && matchedSaps.length === 1 && t.party_id) {
          const betterTdsMatch = sapRows.some(
            (other) =>
              other.document_no !== s.document_no &&
              other.party_id === t.party_id &&
              other.document_type === expectedDocType &&
              (sapRemaining.get(other.document_no) || 0) > 0.01 &&
              matchWithTds(
                toNum(other.net_amount),
                sapRemaining.get(other.document_no) || 0,
                tRem,
                learnedTdsRate.get(t.party_id) ?? null
              ).matched
          );
          if (betterTdsMatch) continue;
        }

        let cashAllocated = Math.min(tRem, sRem);
        let tdsAllocated = 0;
        let reason = `Reference ${s.normalized_ref} in narration`;

        if (tdsCheck.matched && sRem === grossAmt) {
          cashAllocated = tRem;
          tdsAllocated = tdsCheck.tdsAmount;
          if (netAmt > 0 && tdsAllocated > 0) {
            learnedTdsRate.set(s.party_id, tdsAllocated / netAmt);
          }
        } else if (cashAllocated + tdsAllocated < grossAmt - 2.0) {
          reason = `Reference ${s.normalized_ref} in narration; part payment`;
        }

        linksToInsert.push({
          left_source: 'sap',
          left_id: s.document_no,
          right_source: 'tally',
          right_id: t.voucher_no,
          cash_allocated: cashAllocated,
          tds_allocated: tdsAllocated,
          match_type: 'exact',
          confidence: 1.0,
          reason,
        });

        sapRemaining.set(s.document_no, Math.max(0, sRem - cashAllocated - tdsAllocated));
        tallyRemaining.set(t.voucher_no, Math.max(0, tRem - cashAllocated));
      }
    }

    // Pass A2: Fuzzy Party + TDS + Date
    for (const t of activeTally) {
      const tRem = tallyRemaining.get(t.voucher_no) || 0;
      if (tRem <= 0.01 || !t.party_id) continue;
      const expectedDocType = t.direction === 'in' ? 'Sales' : 'Purchase';

      const candidates = [];
      for (const s of sapRows) {
        if (s.party_id !== t.party_id || s.document_type !== expectedDocType) continue;
        const sRem = sapRemaining.get(s.document_no) || 0;
        if (sRem <= 0.01) continue;

        const tdsRes = matchWithTds(
          toNum(s.net_amount),
          sRem,
          tRem,
          learnedTdsRate.get(s.party_id) ?? null
        );
        if (tdsRes.matched) {
          candidates.push({ sap: s, tdsRes });
        }
      }

      if (candidates.length === 1) {
        const { sap: s, tdsRes } = candidates[0];
        linksToInsert.push({
          left_source: 'sap',
          left_id: s.document_no,
          right_source: 'tally',
          right_id: t.voucher_no,
          cash_allocated: tRem,
          tds_allocated: tdsRes.tdsAmount,
          match_type: 'fuzzy',
          confidence: 0.85,
          reason: 'Party, amount (net of TDS) and date',
        });
        sapRemaining.set(s.document_no, 0);
        tallyRemaining.set(t.voucher_no, 0);
      } else if (candidates.length > 1) {
        addException('tally', t.voucher_no, 'needs_review', 'Multiple open SAP invoices match party and amount');
      }
    }

    // Pass A3: 1-to-Many Subset Sum with TDS
    for (const t of activeTally) {
      const tRem = tallyRemaining.get(t.voucher_no) || 0;
      if (tRem <= 0.01 || !t.party_id) continue;
      const expectedDocType = t.direction === 'in' ? 'Sales' : 'Purchase';

      const openSaps = sapRows.filter(
        (s) =>
          s.party_id === t.party_id &&
          s.document_type === expectedDocType &&
          (sapRemaining.get(s.document_no) || 0) > 0.01
      );

      if (openSaps.length >= 2) {
        const learned = learnedTdsRate.get(t.party_id);
        const ratesToTry =
          learned != null
            ? [learned, ...STANDARD_TDS_RATES.filter((r) => r !== learned)]
            : STANDARD_TDS_RATES;

        let matchedSubset = null;
        let matchedRate = 0;

        for (const rate of ratesToTry) {
          const subset = findSubsetSum(openSaps, tRem, 2, 5, (s) => {
            const sRem = sapRemaining.get(s.document_no) || 0;
            const tds = Math.round(toNum(s.net_amount) * rate);
            return Math.max(0, sRem - tds);
          });
          if (subset) {
            matchedSubset = subset;
            matchedRate = rate;
            break;
          }
        }

        if (matchedSubset) {
          for (const s of matchedSubset) {
            const sRem = sapRemaining.get(s.document_no) || 0;
            const tds = Math.round(toNum(s.net_amount) * matchedRate);
            const cash = Math.max(0, sRem - tds);
            linksToInsert.push({
              left_source: 'sap',
              left_id: s.document_no,
              right_source: 'tally',
              right_id: t.voucher_no,
              cash_allocated: cash,
              tds_allocated: tds,
              match_type: 'fuzzy',
              confidence: 0.85,
              reason: 'Party, combined amount (net of TDS) and date',
            });
            sapRemaining.set(s.document_no, 0);
          }
          tallyRemaining.set(t.voucher_no, 0);
        }
      }
    }

    // Pass A3b: Many-to-One Partial Payments (2-3 Tally vouchers -> 1 SAP invoice)
    for (const s of sapRows) {
      const sRem = sapRemaining.get(s.document_no) || 0;
      if (sRem <= 0.01 || !s.party_id) continue;
      const expectedDir = s.document_type === 'Sales' ? 'in' : 'out';

      const openTallies = activeTally.filter(
        (t) =>
          t.party_id === s.party_id &&
          t.direction === expectedDir &&
          (tallyRemaining.get(t.voucher_no) || 0) > 0.01
      );

      if (openTallies.length >= 2) {
        const learned = learnedTdsRate.get(s.party_id);
        const ratesToTry =
          learned != null
            ? [learned, ...STANDARD_TDS_RATES.filter((r) => r !== learned)]
            : STANDARD_TDS_RATES;

        for (const rate of ratesToTry) {
          const tds = Math.round(toNum(s.net_amount) * rate);
          const targetCash = Math.max(0, sRem - tds);
          const subset = findSubsetSum(openTallies, targetCash, 2, 3, (t) => tallyRemaining.get(t.voucher_no) || 0);
          if (subset) {
            subset.forEach((t, idx) => {
              const tRem = tallyRemaining.get(t.voucher_no) || 0;
              linksToInsert.push({
                left_source: 'sap',
                left_id: s.document_no,
                right_source: 'tally',
                right_id: t.voucher_no,
                cash_allocated: tRem,
                tds_allocated: idx === subset.length - 1 ? tds : 0,
                match_type: 'fuzzy',
                confidence: 0.85,
                reason: 'Multiple partial payments for SAP invoice',
              });
              tallyRemaining.set(t.voucher_no, 0);
            });
            sapRemaining.set(s.document_no, 0);
            break;
          }
        }
      }
    }

    // 3. Stage B: Tally Vouchers <-> Bank Lines
    // Pass B1a: Exact Amount + Party/Ref/Keyword + Date Window [-2, +7 days]
    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no)) continue;
      const tAmt = toNum(t.amount);

      const match = bankRows.find((b) => {
        if (bankLinked.has(b.txn_id)) return false;
        if (b.direction !== t.direction) return false;
        if (Math.abs(toNum(b.amount) - tAmt) > 0.01) return false;
        const diffDays = daysBetween(t.voucher_date, b.txn_date);
        if (diffDays < -3 || diffDays > 15) return false;

        const refMatch = refsOverlap(t.extracted_refs, b.extracted_refs);
        const bankPartyId = resolvePartyId(
          extractBankPartySegment(b.description),
          b.direction,
          sapParties
        );
        const partyMatch = t.party_id && bankPartyId === t.party_id;
        const kwMatch = matchingKeyword(t.raw_party_ledger || t.narration, b.description);

        return refMatch || partyMatch || kwMatch;
      });

      if (match) {
        linksToInsert.push({
          left_source: 'tally',
          left_id: t.voucher_no,
          right_source: 'bank',
          right_id: match.txn_id,
          cash_allocated: tAmt,
          tds_allocated: 0,
          match_type: 'exact',
          confidence: 1.0,
          reason: 'Same amount, party and date window',
        });
        tallyBankLinked.add(t.voucher_no);
        bankLinked.add(match.txn_id);
      }
    }

    // Pass B1b: Unique Exact Amount + Date Window [-2, +7 days] Fallback
    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no)) continue;
      const tAmt = toNum(t.amount);

      const candidates = bankRows.filter((b) => {
        if (bankLinked.has(b.txn_id)) return false;
        if (b.direction !== t.direction) return false;
        if (Math.abs(toNum(b.amount) - tAmt) > 0.01) return false;
        const diffDays = daysBetween(t.voucher_date, b.txn_date);
        return diffDays >= -3 && diffDays <= 15;
      });

      if (candidates.length === 1) {
        const match = candidates[0];
        linksToInsert.push({
          left_source: 'tally',
          left_id: t.voucher_no,
          right_source: 'bank',
          right_id: match.txn_id,
          cash_allocated: tAmt,
          tds_allocated: 0,
          match_type: 'exact',
          confidence: 1.0,
          reason: 'Same amount and date window',
        });
        tallyBankLinked.add(t.voucher_no);
        bankLinked.add(match.txn_id);
      } else if (candidates.length > 1) {
        const tTokens = new Set(tokenizeParty(`${t.raw_party_ledger || ''} ${t.narration || ''}`));
        let best = null;
        let bestScore = -1;
        let tied = false;

        for (const b of candidates) {
          const bTokens = tokenizeParty(b.description);
          const score = bTokens.filter((tok) => tTokens.has(tok)).length;
          if (score > bestScore) {
            bestScore = score;
            best = b;
            tied = false;
          } else if (score === bestScore) {
            tied = true;
          }
        }

        if (best && !tied && bestScore > 0) {
          linksToInsert.push({
            left_source: 'tally',
            left_id: t.voucher_no,
            right_source: 'bank',
            right_id: best.txn_id,
            cash_allocated: tAmt,
            tds_allocated: 0,
            match_type: 'exact',
            confidence: 1.0,
            reason: 'Same amount and date window',
          });
          tallyBankLinked.add(t.voucher_no);
          bankLinked.add(best.txn_id);
        }
      }
    }

    // Pass B2: 1-to-Many Splits & Journal Batches
    for (const b of bankRows) {
      if (bankLinked.has(b.txn_id)) continue;
      const bAmt = toNum(b.amount);
      const bankPartyId = resolvePartyId(
        extractBankPartySegment(b.description),
        b.direction,
        sapParties
      );

      if (bankPartyId) {
        const candidateVouchers = activeTally.filter(
          (t) =>
            !tallyBankLinked.has(t.voucher_no) &&
            t.party_id === bankPartyId &&
            t.direction === b.direction &&
            daysBetween(t.voucher_date, b.txn_date) >= -3 &&
            daysBetween(t.voucher_date, b.txn_date) <= 15
        );
        const subset = findSubsetSum(candidateVouchers, bAmt, 2, 5, (t) => toNum(t.amount));
        if (subset) {
          for (const t of subset) {
            linksToInsert.push({
              left_source: 'tally',
              left_id: t.voucher_no,
              right_source: 'bank',
              right_id: b.txn_id,
              cash_allocated: toNum(t.amount),
              tds_allocated: 0,
              match_type: 'fuzzy',
              confidence: 0.8,
              reason: 'One bank line for several vouchers',
            });
            tallyBankLinked.add(t.voucher_no);
          }
          bankLinked.add(b.txn_id);
        }
      }
    }

    // Journal batches
    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no) || t.voucher_type !== 'Journal') continue;
      const tAmt = toNum(t.amount);
      const candidateBanks = bankRows.filter(
        (b) =>
          !bankLinked.has(b.txn_id) &&
          b.direction === t.direction &&
          b.fiscal_month === t.fiscal_month
      );

      let matchedBanks = null;
      const tText = `${t.raw_party_ledger || ''} ${t.narration || ''}`;
      if (/charge|chgs|bank\s*fee|rtgs|neft/i.test(tText)) {
        const chargeBanks = candidateBanks.filter((b) => {
          const d = String(b.description || '');
          return /chgs|charge|fee|sms|gst/i.test(d) && toNum(b.amount) <= 200;
        });
        const total = chargeBanks.reduce((sum, b) => sum + toNum(b.amount), 0);
        if (chargeBanks.length >= 2 && Math.abs(total - tAmt) <= 5.0) {
          matchedBanks = chargeBanks;
        } else if (chargeBanks.length >= 3 && total > tAmt + 2.0) {
          // Try excluding 1 unbooked bank charge outlier
          const outlierIdx = chargeBanks.findIndex(
            (b) => Math.abs(total - toNum(b.amount) - tAmt) <= 2.0
          );
          if (outlierIdx !== -1) {
            matchedBanks = chargeBanks.filter((_, idx) => idx !== outlierIdx);
          }
        }
      }

      if (!matchedBanks) {
        matchedBanks = findSubsetSum(candidateBanks, tAmt, 2, 5, (b) => toNum(b.amount));
      }

      if (matchedBanks) {
        for (const b of matchedBanks) {
          linksToInsert.push({
            left_source: 'tally',
            left_id: t.voucher_no,
            right_source: 'bank',
            right_id: b.txn_id,
            cash_allocated: toNum(b.amount),
            tds_allocated: 0,
            match_type: 'fuzzy',
            confidence: 0.8,
            reason: 'Journal entry covering multiple bank lines',
          });
          bankLinked.add(b.txn_id);
        }
        tallyBankLinked.add(t.voucher_no);
      }
    }

    // Pass B3: Amount Mismatch Exceptions
    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no)) continue;
      const tAmt = toNum(t.amount);

      const candidate = bankRows.find((b) => {
        if (bankLinked.has(b.txn_id) || b.direction !== t.direction) return false;
        const diffDays = daysBetween(t.voucher_date, b.txn_date);
        if (diffDays < -3 || diffDays > 15) return false;

        const refMatch = refsOverlap(t.extracted_refs, b.extracted_refs);
        const bankPartyId = resolvePartyId(
          extractBankPartySegment(b.description),
          b.direction,
          sapParties
        );
        return refMatch || (t.party_id && bankPartyId === t.party_id);
      });

      if (candidate) {
        const bAmt = toNum(candidate.amount);
        const diff = Number((tAmt - bAmt).toFixed(2));
        if (t.direction === 'in' && diff > 0 && diff <= 100) {
          linksToInsert.push({
            left_source: 'tally',
            left_id: t.voucher_no,
            right_source: 'bank',
            right_id: candidate.txn_id,
            cash_allocated: bAmt,
            tds_allocated: 0,
            match_type: 'fuzzy',
            confidence: 0.8,
            reason: 'Bank transfer fee deducted',
          });
          addException(
            'tally',
            t.voucher_no,
            'amount_mismatch',
            `Bank credit is Rs ${diff} less than the voucher: customer's bank deducted charges`
          );
          tallyBankLinked.add(t.voucher_no);
          bankLinked.add(candidate.txn_id);
        } else if (isDigitTransposition(tAmt, bAmt)) {
          linksToInsert.push({
            left_source: 'tally',
            left_id: t.voucher_no,
            right_source: 'bank',
            right_id: candidate.txn_id,
            cash_allocated: bAmt,
            tds_allocated: 0,
            match_type: 'fuzzy',
            confidence: 0.8,
            reason: 'Digit transposition amount mismatch',
          });
          addException(
            'tally',
            t.voucher_no,
            'amount_mismatch',
            `Voucher says ${tAmt}, bank paid ${bAmt}`
          );
          tallyBankLinked.add(t.voucher_no);
          bankLinked.add(candidate.txn_id);
        }
      }
    }

    // Pass B4: Exact Amount + Party/Ref Fallback (any date, e.g. date typo like PMT-1811)
    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no)) continue;
      const tAmt = toNum(t.amount);
      const match = bankRows.find((b) => {
        if (bankLinked.has(b.txn_id) || b.direction !== t.direction) return false;
        if (Math.abs(toNum(b.amount) - tAmt) > 0.01) return false;
        const refMatch = refsOverlap(t.extracted_refs, b.extracted_refs);
        const bankPartyId = resolvePartyId(
          extractBankPartySegment(b.description),
          b.direction,
          sapParties
        );
        return refMatch || (t.party_id && bankPartyId === t.party_id);
      });
      if (match) {
        linksToInsert.push({
          left_source: 'tally',
          left_id: t.voucher_no,
          right_source: 'bank',
          right_id: match.txn_id,
          cash_allocated: tAmt,
          tds_allocated: 0,
          match_type: 'fuzzy',
          confidence: 0.85,
          reason: 'Same amount and party/reference',
        });
        tallyBankLinked.add(t.voucher_no);
        bankLinked.add(match.txn_id);
      }
    }

    // 4. Stage C: Remaining Unmatched Records
    for (const b of bankRows) {
      if (bankLinked.has(b.txn_id)) continue;
      const descUpper = String(b.description || '').toUpperCase();
      const isCharge = descUpper.includes('CHARGES') || descUpper.includes('INTEREST') || descUpper.includes('FEE');
      addException(
        'bank',
        b.txn_id,
        'unmatched',
        isCharge ? 'Bank charge not booked in Tally' : 'Unmatched bank transaction'
      );
    }

    for (const t of activeTally) {
      if (tallyBankLinked.has(t.voucher_no)) continue;
      addException('tally', t.voucher_no, 'unmatched', 'Voucher not cleared in bank statement');
    }

    // 5. Assign match_group_id and insert links
    const tallyToGroup = new Map();
    let groupCounter = 1;

    for (const link of linksToInsert) {
      let groupId;
      if (link.left_source === 'sap' && link.right_source === 'tally') {
        groupId = `M${String(groupCounter++).padStart(5, '0')}`;
        tallyToGroup.set(link.right_id, groupId);
      } else if (link.left_source === 'tally' && link.right_source === 'bank') {
        groupId = tallyToGroup.get(link.left_id) || `M${String(groupCounter++).padStart(5, '0')}`;
      }

      await client.query(
        `INSERT INTO reconciliation_links (
           match_group_id, left_source, left_id, right_source, right_id,
           cash_allocated, tds_allocated, match_type, confidence, reason
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (left_source, left_id, right_source, right_id) DO NOTHING`,
        [
          groupId,
          link.left_source,
          link.left_id,
          link.right_source,
          link.right_id,
          link.cash_allocated,
          link.tds_allocated,
          link.match_type,
          link.confidence,
          link.reason,
        ]
      );
    }

    for (const ex of exceptionsToInsert) {
      await client.query(
        `INSERT INTO reconciliation_exceptions (source, record_id, exception_type, note)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (source, record_id) DO NOTHING`,
        [ex.source, ex.recordId, ex.exceptionType, ex.note]
      );
    }

    await client.query('COMMIT');
    console.log(
      `[reconcile] Completed: ${linksToInsert.length} links, ${exceptionsToInsert.length} exceptions.`
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

