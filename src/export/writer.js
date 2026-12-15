import fs from 'node:fs/promises';
import path from 'node:path';
import { pool } from '../db/pool.js';
import { calculateAllMIS } from '../mis/calculator.js';

function csvEscape(val) {
  if (val == null) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports matches.csv, exceptions.csv, and mis_summary.json to outputDir.
 * Optionally filters by targetMonths (e.g., ['2026-07'] or '2026-07').
 *
 * @param {string} outputDir
 * @param {string[] | string | null} [targetMonths=null]
 * @param {Record<string, object> | null} [misData=null]
 */
export async function exportOutputs(outputDir, targetMonths = null, misData = null) {
  await fs.mkdir(outputDir, { recursive: true });

  const months = Array.isArray(targetMonths)
    ? targetMonths
    : targetMonths
      ? [targetMonths]
      : null;

  // 1. Export matches.csv
  let matchesQuery = `
    SELECT rl.match_group_id AS match_id,
           rl.left_source,
           rl.left_id,
           rl.right_source,
           rl.right_id,
           rl.match_type,
           rl.confidence,
           rl.reason
    FROM reconciliation_links rl
  `;
  const matchesParams = [];

  if (months && months.length > 0) {
    matchesQuery += `
      LEFT JOIN tally_vouchers tl ON rl.left_source = 'tally' AND rl.left_id = tl.voucher_no
      LEFT JOIN tally_vouchers tr ON rl.right_source = 'tally' AND rl.right_id = tr.voucher_no
      LEFT JOIN bank_transactions b ON rl.right_source = 'bank' AND rl.right_id = b.txn_id
      WHERE (rl.left_source = 'sap' AND rl.right_source = 'tally' AND tr.fiscal_month = ANY($1))
         OR (rl.left_source = 'tally' AND rl.right_source = 'bank' AND (tl.fiscal_month = ANY($1) OR b.fiscal_month = ANY($1)))
    `;
    matchesParams.push(months);
  }

  matchesQuery += ` ORDER BY rl.link_id`;

  const { rows: matchRows } = await pool.query(matchesQuery, matchesParams);
  const matchHeader = 'match_id,left_source,left_id,right_source,right_id,match_type,confidence,reason';
  const matchLines = matchRows.map((r) =>
    [
      r.match_id,
      r.left_source,
      r.left_id,
      r.right_source,
      r.right_id,
      r.match_type,
      r.confidence,
      r.reason,
    ]
      .map(csvEscape)
      .join(',')
  );

  await fs.writeFile(
    path.join(outputDir, 'matches.csv'),
    [matchHeader, ...matchLines].join('\n') + '\n',
    'utf8'
  );

  // 2. Export exceptions.csv
  let exceptionsQuery = `
    SELECT re.source, re.record_id, re.exception_type, re.note
    FROM reconciliation_exceptions re
  `;
  const exceptionsParams = [];

  if (months && months.length > 0) {
    exceptionsQuery += `
      LEFT JOIN sap_invoices s ON re.source = 'sap' AND re.record_id = s.document_no
      LEFT JOIN tally_vouchers t ON re.source = 'tally' AND re.record_id = t.voucher_no
      LEFT JOIN bank_transactions b ON re.source = 'bank' AND re.record_id = b.txn_id
      WHERE s.fiscal_month = ANY($1)
         OR t.fiscal_month = ANY($1)
         OR b.fiscal_month = ANY($1)
    `;
    exceptionsParams.push(months);
  }

  exceptionsQuery += ` ORDER BY re.exception_id`;

  const { rows: exRows } = await pool.query(exceptionsQuery, exceptionsParams);
  const exHeader = 'source,record_id,exception_type,note';
  const exLines = exRows.map((r) =>
    [r.source, r.record_id, r.exception_type, r.note].map(csvEscape).join(',')
  );

  await fs.writeFile(
    path.join(outputDir, 'exceptions.csv'),
    [exHeader, ...exLines].join('\n') + '\n',
    'utf8'
  );

  // 3. Export mis_summary.json
  const resolvedMis = misData ?? (await calculateAllMIS(months));
  await fs.writeFile(
    path.join(outputDir, 'mis_summary.json'),
    JSON.stringify(resolvedMis, null, 2) + '\n',
    'utf8'
  );

  console.log(
    `[export] Wrote ${matchRows.length} matches, ${exRows.length} exceptions, and mis_summary.json to ${outputDir}.`
  );
}
