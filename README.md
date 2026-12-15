# Zenalyst Mini MIS Dashboard

A 3-way financial reconciliation pipeline that ingests SAP invoices, Tally vouchers, and Bank statements into PostgreSQL, reconciles them across multi-pass deterministic rules, and serves a CFO MIS Dashboard in React.

**Walkthrough Video:** https://drive.google.com/file/d/1f1r9xjCgWrN89liO2w9ra2JqewN75Yxr/view?usp=sharing

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   npm --prefix client install
   ```
2. **Configure environment:**
   ```bash
   cp .env.example .env
   # Edit DATABASE_URL and PORT if needed
   ```
3. **Initialize PostgreSQL schema:**
   ```bash
   npm run db:init
   ```
4. **Run the reconciliation CLI:**
   ```bash
   ./run --input ./data --output ./final_outputs
   ```
   Use `--month 2026-07` to filter exported `matches.csv`, `exceptions.csv`, and `mis_summary.json` to a single fiscal month.
5. **Build & launch the MIS Dashboard:**
   ```bash
   npm --prefix client run build && node server/index.js
   ```
   Open `http://localhost:5000`.

## How Reconciliation Works

- **Entity Resolution (`src/ingest/partyMatcher.js`):** Inconsistent party names across SAP (`"Sri Balaji Cements Pvt Ltd"`), Tally (`"Balaji Cements (Sri)"`), and truncated Bank descriptions (`"TUNGABHADRA BUILDERS L"`) are normalized by stripping corporate suffixes, punctuation, and whitespace, then matched via concatenated keys, token-prefix matching, and acronym matching (e.g., `RMC` -> `Ready Mix Concrete`).
- **SAP <-> Tally Matching (`src/reconcile/engine.js`):**
  - **Exact Reference:** Extracts single or comma-separated invoice references from Tally narrations (`"Inv 2129, 2144"`) and matches them against `sap_invoices.normalized_ref`, learning each party's TDS rate along the way. If a mistyped reference fails TDS math while another open invoice for the same party matches, it defers to fuzzy matching.
  - **TDS & Subset-Sum:** Tests statutory Indian TDS rates (`0%`, `0.1%`, `1%`, `2%`, `5%`, `10%`) on pre-GST `net_amount` (`±₹2.00` tolerance) for 1-to-1 matches, 1-to-many combined vouchers, and many-to-one partial payments.
- **Tally <-> Bank Matching & Exceptions:**
  - **Duplicate Isolation:** Detects duplicate Tally vouchers (same party, direction, and amount within 2 days without backing SAP/Bank lines), flags the later voucher as `duplicate`, and excludes it from matching.
  - **Clearing & Batches:** Matches 1-to-1 within a `[-3, +15]` day clearing window (with a unique exact-amount fallback), 1-to-many voucher splits, and monthly bank-charge Journal batches (supporting 1 unbooked fee outlier so truly unbooked charges stay in `exceptions.csv`).
  - **Amount Mismatches:** Catches bank transfer fee deductions (`0 < diff <= ₹100`) and digit transpositions (`105686.66` vs `105668.66`), linking them while flagging `tally` as `amount_mismatch`.

## Key Accounting Assumptions

- Unpaid SAP invoices are **not** flagged in `exceptions.csv`; they represent normal open receivables and payables.
- Accrual `revenue` and `expenses` use `sap_invoices.posting_date` (`net_amount`, excluding GST).
- `receivables_outstanding` and `payables_outstanding` for a given month-end count the full `gross_amount` of any invoice posted on or before month-end whose `cash_allocated + tds_allocated` from Tally vouchers dated on or before month-end is still below `gross_amount - ₹2.00`.
- Active reporting months are derived from `bank_transactions` (`2026-07` through `2026-09`) so pre-July open invoices do not create empty `₹0.00` rows.

## Validation Summary (July 2026)

Benchmarked against `./data/answer_key_july`:
- **`matches.csv`:** **98.54% F1** (`99.83%` Precision, `97.29%` Recall)
- **`exceptions.csv`:** **90.91% F1** (`100.00%` Recall, `83.33%` Precision)
