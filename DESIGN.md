# Architecture & Scaling Design

## Schema & Indexing Rationale

The PostgreSQL schema (`src/db/schema.sql`) uses **natural primary keys** (`document_no`, `voucher_no`, `txn_id`) so `ingestAll()` can run idempotently via `INSERT ... ON CONFLICT DO UPDATE` without duplicate rows on re-runs.

Settlements are modeled as a directed graph in `reconciliation_links` (`sap -> tally` and `tally -> bank`, enforced by `chk_valid_edge`) rather than foreign-key columns on the source tables. This naturally supports partial payments, 1-to-many combined vouchers, and many-to-one splits while tracking `cash_allocated` and `tds_allocated` per edge.

Targeted indexes support the hot query paths:
- `sap_invoices(normalized_ref)` for Pass A1 reference lookups.
- `sap_invoices(party_id, posting_date)` and `tally_vouchers(party_id, voucher_date)` for party-scoped open-invoice and date-window scans.
- `bank_transactions(txn_date, direction, amount)` for Pass B1 clearing window lookups.
- `(fiscal_month)` indexes on all three source tables for monthly MIS aggregation and `--month` export filtering.

## Scaling to 50 Clients × 10 Lakh Transactions/Month (50M Rows/Month)

1. **Multi-Tenant Isolation:**
   Add `client_id` as the **leading column** in all primary keys, unique constraints, and composite indexes (e.g., `(client_id, fiscal_month, party_id)`), backed by PostgreSQL Row-Level Security (RLS) so queries never leak across tenants.

2. **Monthly Declarative Partitioning:**
   Partition `sap_invoices`, `tally_vouchers`, `bank_transactions`, and `reconciliation_links` by `RANGE (fiscal_month)`. Monthly MIS queries and reconciliation runs touch only the active month's partition, and historical years can be archived or dropped without `VACUUM` overhead.

3. **Streaming Ingestion (`COPY`) & Async Worker Queues:**
   Replace row-by-row parameterized `INSERT`s with PostgreSQL `COPY FROM STDIN` into `UNLOGGED` staging tables, followed by a single set-based `INSERT INTO ... SELECT ... ON CONFLICT DO UPDATE`. Offload reconciliation and MIS calculation to per-tenant async worker queues (e.g., BullMQ + Redis) so one client's heavy subset-sum job never blocks API traffic or other tenants.
