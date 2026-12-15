import fs from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { pool } from '../db/pool.js';
import {
  parseFlexibleDate,
  parseIndianAmount,
  normalizeReference,
  extractReferencesFromText,
} from './parsers.js';
import { buildNormalizedKey, resolvePartyId } from './partyMatcher.js';

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function parseDateOrIso(rawDate) {
  if (!rawDate) return null;
  const trimmed = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { isoDate: trimmed, fiscalMonth: trimmed.slice(0, 7) };
  }
  return parseFlexibleDate(trimmed);
}

async function readCsv(filePath) {
  const content = await fs.readFile(filePath, 'utf8');
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });
}

/**
 * Ingests opening_balances.json, sap_invoices.csv, tally_vouchers.csv, and
 * bank_statement.csv from inputDir into PostgreSQL idempotently.
 *
 * @param {string} inputDir
 */
export async function ingestAll(inputDir) {
  const client = await pool.connect();
  const counts = {
    parties: 0,
    sapInvoices: 0,
    tallyVouchers: 0,
    bankTransactions: 0,
  };

  try {
    await client.query('BEGIN');

    // 1. Load opening_balances.json (if present)
    const openingPath = path.join(inputDir, 'opening_balances.json');
    if (await fileExists(openingPath)) {
      const rawJson = await fs.readFile(openingPath, 'utf8');
      const ob = JSON.parse(rawJson);
      const asOf = parseDateOrIso(ob.as_of_date ?? ob.as_of);

      await client.query(
        `INSERT INTO account_metadata (
           account_key, as_of_date, tally_opening_balance, bank_opening_balance, note
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (account_key) DO UPDATE SET
           as_of_date = EXCLUDED.as_of_date,
           tally_opening_balance = EXCLUDED.tally_opening_balance,
           bank_opening_balance = EXCLUDED.bank_opening_balance,
           note = EXCLUDED.note`,
        [
          'primary_current_account',
          asOf.isoDate,
          parseIndianAmount(ob.tally_bank_ledger_opening_balance),
          parseIndianAmount(ob.bank_statement_opening_balance),
          ob.note ?? null,
        ]
      );
    }

    // 2. Load sap_invoices.csv FIRST
    const sapPath = path.join(inputDir, 'sap_invoices.csv');
    if (await fileExists(sapPath)) {
      const sapRows = await readCsv(sapPath);
      const seenParties = new Set();

      for (const row of sapRows) {
        const partyId = row['Customer/Vendor ID'];
        const rawPartyName = row['Customer/Vendor Name'];
        const docType = row['Document Type'];
        const partyType = docType === 'Sales' ? 'customer' : 'vendor';
        let normalizedKey = buildNormalizedKey(rawPartyName) || partyId.toLowerCase();

        if (!seenParties.has(partyId)) {
          // Handle rare normalized_key collision with a different party_id
          const existingKey = await client.query(
            `SELECT party_id FROM parties WHERE normalized_key = $1 AND party_id <> $2`,
            [normalizedKey, partyId]
          );
          if (existingKey.rowCount > 0) {
            normalizedKey = `${normalizedKey}_${partyId.toLowerCase()}`;
          }

          await client.query(
            `INSERT INTO parties (party_id, canonical_name, normalized_key, party_type, aliases)
             VALUES ($1, $2, $3, $4, $5::jsonb)
             ON CONFLICT (party_id) DO UPDATE SET
               canonical_name = EXCLUDED.canonical_name,
               normalized_key = EXCLUDED.normalized_key,
               party_type = EXCLUDED.party_type`,
            [partyId, rawPartyName, normalizedKey, partyType, JSON.stringify([rawPartyName])]
          );
          seenParties.add(partyId);
          counts.parties += 1;
        }

        const posting = parseDateOrIso(row['Posting Date']);
        const due = parseDateOrIso(row['Due Date']);
        const netAmount = parseIndianAmount(row['Net Amount']);
        const gstAmount = parseIndianAmount(row['GST Amount']);
        const grossAmount = parseIndianAmount(row['Gross Amount']);
        const refNo = row['Reference'] || null;
        const normalizedRef = refNo ? normalizeReference(refNo) : null;

        await client.query(
          `INSERT INTO sap_invoices (
             document_no, document_type, party_id, raw_party_name,
             reference_no, normalized_ref, posting_date, due_date,
             net_amount, gst_amount, gross_amount, fiscal_month
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (document_no) DO UPDATE SET
             document_type = EXCLUDED.document_type,
             party_id = EXCLUDED.party_id,
             raw_party_name = EXCLUDED.raw_party_name,
             reference_no = EXCLUDED.reference_no,
             normalized_ref = EXCLUDED.normalized_ref,
             posting_date = EXCLUDED.posting_date,
             due_date = EXCLUDED.due_date,
             net_amount = EXCLUDED.net_amount,
             gst_amount = EXCLUDED.gst_amount,
             gross_amount = EXCLUDED.gross_amount,
             fiscal_month = EXCLUDED.fiscal_month`,
          [
            row['Document No'],
            docType,
            partyId,
            rawPartyName,
            refNo,
            normalizedRef,
            posting.isoDate,
            due ? due.isoDate : null,
            netAmount,
            gstAmount,
            grossAmount,
            posting.fiscalMonth,
          ]
        );
        counts.sapInvoices += 1;
      }
    }

    // 3. Load tally_vouchers.csv SECOND
    const tallyPath = path.join(inputDir, 'tally_vouchers.csv');
    if (await fileExists(tallyPath)) {
      const { rows: sapParties } = await client.query(
        `SELECT party_id, canonical_name, normalized_key, party_type
         FROM parties
         WHERE party_type IN ('customer', 'vendor')`
      );

      const tallyRows = await readCsv(tallyPath);
      const nonSapSeen = new Set();

      for (const row of tallyRows) {
        const debit = parseIndianAmount(row['Debit']);
        const credit = parseIndianAmount(row['Credit']);
        const direction = debit > 0 ? 'in' : 'out';
        const amount = debit > 0 ? debit : credit;

        const rawLedger = row['Party Ledger'] || '';
        let partyId = resolvePartyId(rawLedger, direction, sapParties);

        if (partyId) {
          // Append rawLedger to aliases if not already present
          if (rawLedger) {
            await client.query(
              `UPDATE parties
               SET aliases = CASE
                 WHEN aliases @> $2::jsonb THEN aliases
                 ELSE aliases || $2::jsonb
               END
               WHERE party_id = $1`,
              [partyId, JSON.stringify([rawLedger])]
            );
          }
        } else {
          const normKey = buildNormalizedKey(rawLedger);
          partyId = normKey ? `NONSAP-${normKey.slice(0, 40)}` : 'NONSAP-GENERAL';
          const nonSapKey = `nonsap_${normKey || 'general'}`;

          if (!nonSapSeen.has(partyId)) {
            await client.query(
              `INSERT INTO parties (party_id, canonical_name, normalized_key, party_type, aliases)
               VALUES ($1, $2, $3, 'non_sap', $4::jsonb)
               ON CONFLICT (party_id) DO UPDATE SET
                 canonical_name = EXCLUDED.canonical_name`,
              [partyId, rawLedger || 'General Non-SAP', nonSapKey, JSON.stringify(rawLedger ? [rawLedger] : [])]
            );
            nonSapSeen.add(partyId);
            counts.parties += 1;
          }
        }

        const voucherDate = parseDateOrIso(row['Date']);
        const narration = row['Narration'] || null;
        const extractedRefs = extractReferencesFromText(narration);

        await client.query(
          `INSERT INTO tally_vouchers (
             voucher_no, voucher_type, voucher_date, party_id, raw_party_ledger,
             narration, extracted_refs, direction, amount, fiscal_month
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
           ON CONFLICT (voucher_no) DO UPDATE SET
             voucher_type = EXCLUDED.voucher_type,
             voucher_date = EXCLUDED.voucher_date,
             party_id = EXCLUDED.party_id,
             raw_party_ledger = EXCLUDED.raw_party_ledger,
             narration = EXCLUDED.narration,
             extracted_refs = EXCLUDED.extracted_refs,
             direction = EXCLUDED.direction,
             amount = EXCLUDED.amount,
             fiscal_month = EXCLUDED.fiscal_month`,
          [
            row['Voucher No'],
            row['Voucher Type'],
            voucherDate.isoDate,
            partyId,
            rawLedger || null,
            narration,
            JSON.stringify(extractedRefs),
            direction,
            amount,
            voucherDate.fiscalMonth,
          ]
        );
        counts.tallyVouchers += 1;
      }
    }

    // 4. Load bank_statement.csv THIRD
    const bankPath = path.join(inputDir, 'bank_statement.csv');
    if (await fileExists(bankPath)) {
      const bankRows = await readCsv(bankPath);

      for (const row of bankRows) {
        const credit = parseIndianAmount(row['Credit']);
        const debit = parseIndianAmount(row['Debit']);
        const direction = credit > 0 ? 'in' : 'out';
        const amount = credit > 0 ? credit : debit;

        const txnDate = parseDateOrIso(row['Txn Date']);
        const valueDate = parseDateOrIso(row['Value Date']);
        const runningBalance = parseIndianAmount(row['Balance']);
        const description = row['Description'] || null;
        const extractedRefs = extractReferencesFromText(description);

        await client.query(
          `INSERT INTO bank_transactions (
             txn_id, txn_date, value_date, description, bank_ref_no,
             extracted_refs, direction, amount, running_balance, fiscal_month
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
           ON CONFLICT (txn_id) DO UPDATE SET
             txn_date = EXCLUDED.txn_date,
             value_date = EXCLUDED.value_date,
             description = EXCLUDED.description,
             bank_ref_no = EXCLUDED.bank_ref_no,
             extracted_refs = EXCLUDED.extracted_refs,
             direction = EXCLUDED.direction,
             amount = EXCLUDED.amount,
             running_balance = EXCLUDED.running_balance,
             fiscal_month = EXCLUDED.fiscal_month`,
          [
            row['Txn ID'],
            txnDate.isoDate,
            valueDate ? valueDate.isoDate : null,
            description,
            row['Ref / Cheque No'] || row['Bank Ref No'] || null,
            JSON.stringify(extractedRefs),
            direction,
            amount,
            runningBalance,
            txnDate.fiscalMonth,
          ]
        );
        counts.bankTransactions += 1;
      }
    }

    await client.query('COMMIT');
    console.log(
      `[ingest] Completed: ${counts.parties} parties, ${counts.sapInvoices} SAP invoices, ${counts.tallyVouchers} Tally vouchers, ${counts.bankTransactions} bank transactions upserted.`
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

