import { pool } from '../db/pool.js';

function round2(val) {
  return Number((Number(val) || 0).toFixed(2));
}

function endOfMonth(fiscalMonth) {
  const [yearStr, monthStr] = fiscalMonth.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;
}

/**
 * Calculates monthly MIS metrics from PostgreSQL for all fiscal months
 * (or filtered to targetMonths).
 *
 * @param {string[] | string | null} [targetMonths=null]
 * @returns {Promise<Record<string, object>>}
 */
export async function calculateAllMIS(targetMonths = null) {
  let months = Array.isArray(targetMonths)
    ? targetMonths
    : targetMonths
      ? [targetMonths]
      : null;

  if (!months || months.length === 0) {
    const { rows } = await pool.query(`
      SELECT DISTINCT fiscal_month FROM (
        SELECT fiscal_month FROM sap_invoices
        UNION
        SELECT fiscal_month FROM tally_vouchers
        UNION
        SELECT fiscal_month FROM bank_transactions
      ) m
      ORDER BY fiscal_month ASC
    `);
    months = rows.map((r) => r.fiscal_month);
  }

  const result = {};

  for (const month of months) {
    const eom = endOfMonth(month);

    // 1. Revenue & 2. Expenses (net_amount, excluding GST)
    const { rows: revExpRows } = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN document_type = 'Sales' THEN net_amount ELSE 0 END), 0) AS revenue,
         COALESCE(SUM(CASE WHEN document_type = 'Purchase' THEN net_amount ELSE 0 END), 0) AS expenses
       FROM sap_invoices
       WHERE fiscal_month = $1`,
      [month]
    );
    const revenue = round2(revExpRows[0]?.revenue);
    const expenses = round2(revExpRows[0]?.expenses);

    // 3. Net Cash Flow
    const { rows: cashFlowRows } = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS net_cash_flow
       FROM bank_transactions
       WHERE fiscal_month = $1`,
      [month]
    );
    const net_cash_flow = round2(cashFlowRows[0]?.net_cash_flow);

    // 4. Closing Bank Balance
    const { rows: balRows } = await pool.query(
      `SELECT running_balance
       FROM bank_transactions
       WHERE fiscal_month = $1
       ORDER BY txn_date DESC, txn_id DESC
       LIMIT 1`,
      [month]
    );
    const closing_bank_balance = round2(balRows[0]?.running_balance);

    // 5. Receivables Outstanding & 6. Payables Outstanding
    const { rows: outstandingRows } = await pool.query(
      `SELECT
         s.document_type,
         s.gross_amount,
         COALESCE(SUM(rl.cash_allocated + rl.tds_allocated), 0) AS settled
       FROM sap_invoices s
       LEFT JOIN reconciliation_links rl
         ON rl.left_source = 'sap' AND rl.left_id = s.document_no AND rl.right_source = 'tally'
       LEFT JOIN tally_vouchers t
         ON rl.right_id = t.voucher_no AND t.voucher_date <= $1::date
       WHERE s.posting_date <= $1::date
       GROUP BY s.document_no, s.document_type, s.gross_amount`,
      [eom]
    );

    let receivables = 0;
    let payables = 0;
    for (const row of outstandingRows) {
      const gross = Number(row.gross_amount) || 0;
      const settled = Number(row.settled) || 0;
      if (settled < gross - 1.0) {
        if (row.document_type === 'Sales') receivables += gross;
        else if (row.document_type === 'Purchase') payables += gross;
      }
    }

    // 7. Top 5 Vendors
    const { rows: vendorRows } = await pool.query(
      `SELECT raw_party_name AS vendor, SUM(net_amount) AS net_amount
       FROM sap_invoices
       WHERE document_type = 'Purchase' AND fiscal_month = $1
       GROUP BY raw_party_name
       ORDER BY SUM(net_amount) DESC
       LIMIT 5`,
      [month]
    );
    const top_5_vendors = vendorRows.map((v) => ({
      vendor: v.vendor,
      net_amount: round2(v.net_amount),
    }));

    // 8. Unreconciled Count & Amount
    const { rows: unrecRows } = await pool.query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(b.amount), 0) AS amt
       FROM bank_transactions b
       WHERE b.fiscal_month = $1
         AND NOT EXISTS (
           SELECT 1 FROM reconciliation_links rl
           WHERE rl.right_source = 'bank' AND rl.right_id = b.txn_id
         )`,
      [month]
    );

    result[month] = {
      revenue,
      expenses,
      net_cash_flow,
      closing_bank_balance,
      receivables_outstanding: round2(receivables),
      payables_outstanding: round2(payables),
      top_5_vendors,
      unreconciled_count: unrecRows[0]?.cnt || 0,
      unreconciled_amount: round2(unrecRows[0]?.amt),
    };
  }

  return result;
}

