import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { pool } from '../src/db/pool.js';
import { calculateAllMIS } from '../src/mis/calculator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/api/overview', async (_req, res) => {
  try {
    const misByMonth = await calculateAllMIS();
    const months = Object.keys(misByMonth).sort();

    const { rows: exceptions } = await pool.query(`
      SELECT
        re.exception_id,
        re.source,
        re.record_id,
        re.exception_type,
        re.note,
        COALESCE(s.fiscal_month, t.fiscal_month, b.fiscal_month) AS fiscal_month
      FROM reconciliation_exceptions re
      LEFT JOIN sap_invoices s ON re.source = 'sap' AND re.record_id = s.document_no
      LEFT JOIN tally_vouchers t ON re.source = 'tally' AND re.record_id = t.voucher_no
      LEFT JOIN bank_transactions b ON re.source = 'bank' AND re.record_id = b.txn_id
      ORDER BY re.source, re.record_id
    `);

    const { rows: linkStatsRows } = await pool.query(`
      SELECT
        COALESCE(tr.fiscal_month, tl.fiscal_month, b.fiscal_month) AS fiscal_month,
        rl.match_type,
        COUNT(*)::int AS count
      FROM reconciliation_links rl
      LEFT JOIN tally_vouchers tl ON rl.left_source = 'tally' AND rl.left_id = tl.voucher_no
      LEFT JOIN tally_vouchers tr ON rl.right_source = 'tally' AND rl.right_id = tr.voucher_no
      LEFT JOIN bank_transactions b ON rl.right_source = 'bank' AND rl.right_id = b.txn_id
      GROUP BY 1, 2
      ORDER BY 1, 2
    `);

    const linkStats = {};
    for (const row of linkStatsRows) {
      const m = row.fiscal_month || 'unknown';
      if (!linkStats[m]) linkStats[m] = { exact: 0, fuzzy: 0, review: 0 };
      linkStats[m][row.match_type] = row.count;
    }

    res.json({ months, misByMonth, exceptions, linkStats });
  } catch (err) {
    console.error('[api/overview] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

const clientDistPath = path.resolve(__dirname, '../client/dist');
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(clientDistPath, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

