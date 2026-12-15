-- Idempotent PostgreSQL DDL for Zenalyst Mini MIS Dashboard

-- 1. Account Metadata
CREATE TABLE IF NOT EXISTS account_metadata (
    account_key VARCHAR(50) PRIMARY KEY,
    as_of_date DATE NOT NULL,
    tally_opening_balance NUMERIC(15, 2) NOT NULL,
    bank_opening_balance NUMERIC(15, 2) NOT NULL,
    note TEXT
);

-- 2. Parties (Canonical entity resolution table)
CREATE TABLE IF NOT EXISTS parties (
    party_id VARCHAR(50) PRIMARY KEY,
    canonical_name VARCHAR(255) NOT NULL,
    normalized_key VARCHAR(255) NOT NULL UNIQUE,
    party_type VARCHAR(20) NOT NULL CHECK (party_type IN ('customer', 'vendor', 'non_sap')),
    aliases JSONB DEFAULT '[]'::jsonb
);

-- 3. SAP Invoices
CREATE TABLE IF NOT EXISTS sap_invoices (
    document_no VARCHAR(50) PRIMARY KEY,
    document_type VARCHAR(20) NOT NULL CHECK (document_type IN ('Sales', 'Purchase')),
    party_id VARCHAR(50) REFERENCES parties(party_id),
    raw_party_name VARCHAR(255) NOT NULL,
    reference_no VARCHAR(100),
    normalized_ref VARCHAR(100),
    posting_date DATE NOT NULL,
    due_date DATE,
    net_amount NUMERIC(15, 2) NOT NULL,
    gst_amount NUMERIC(15, 2) NOT NULL,
    gross_amount NUMERIC(15, 2) NOT NULL,
    fiscal_month VARCHAR(7) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sap_invoices_normalized_ref ON sap_invoices (normalized_ref);
CREATE INDEX IF NOT EXISTS idx_sap_invoices_party_posting ON sap_invoices (party_id, posting_date);
CREATE INDEX IF NOT EXISTS idx_sap_invoices_fiscal_type ON sap_invoices (fiscal_month, document_type);

-- 4. Tally Vouchers
CREATE TABLE IF NOT EXISTS tally_vouchers (
    voucher_no VARCHAR(50) PRIMARY KEY,
    voucher_type VARCHAR(20) NOT NULL CHECK (voucher_type IN ('Receipt', 'Payment', 'Journal')),
    voucher_date DATE NOT NULL,
    party_id VARCHAR(50) REFERENCES parties(party_id),
    raw_party_ledger VARCHAR(255),
    narration TEXT,
    extracted_refs JSONB DEFAULT '[]'::jsonb,
    direction VARCHAR(10) NOT NULL CHECK (direction IN ('in', 'out')),
    amount NUMERIC(15, 2) NOT NULL,
    fiscal_month VARCHAR(7) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tally_vouchers_party_date ON tally_vouchers (party_id, voucher_date);
CREATE INDEX IF NOT EXISTS idx_tally_vouchers_fiscal_month ON tally_vouchers (fiscal_month);

-- 5. Bank Transactions
CREATE TABLE IF NOT EXISTS bank_transactions (
    txn_id VARCHAR(50) PRIMARY KEY,
    txn_date DATE NOT NULL,
    value_date DATE,
    description TEXT,
    bank_ref_no VARCHAR(100),
    extracted_refs JSONB DEFAULT '[]'::jsonb,
    direction VARCHAR(10) NOT NULL CHECK (direction IN ('in', 'out')),
    amount NUMERIC(15, 2) NOT NULL,
    running_balance NUMERIC(15, 2) NOT NULL,
    fiscal_month VARCHAR(7) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bank_transactions_date_dir_amt ON bank_transactions (txn_date, direction, amount);
CREATE INDEX IF NOT EXISTS idx_bank_transactions_fiscal_month ON bank_transactions (fiscal_month);

-- 6. Reconciliation Links
CREATE TABLE IF NOT EXISTS reconciliation_links (
    link_id SERIAL PRIMARY KEY,
    match_group_id VARCHAR(20) NOT NULL,
    left_source VARCHAR(10) NOT NULL CHECK (left_source IN ('sap', 'tally')),
    left_id VARCHAR(50) NOT NULL,
    right_source VARCHAR(10) NOT NULL CHECK (right_source IN ('tally', 'bank')),
    right_id VARCHAR(50) NOT NULL,
    cash_allocated NUMERIC(15, 2) NOT NULL,
    tds_allocated NUMERIC(15, 2) DEFAULT 0.00,
    match_type VARCHAR(15) NOT NULL CHECK (match_type IN ('exact', 'fuzzy', 'review')),
    confidence NUMERIC(3, 2) NOT NULL,
    reason TEXT NOT NULL,
    CONSTRAINT chk_valid_edge CHECK (
        (left_source = 'sap' AND right_source = 'tally')
        OR (left_source = 'tally' AND right_source = 'bank')
    ),
    CONSTRAINT uq_link_pair UNIQUE (left_source, left_id, right_source, right_id)
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_links_left ON reconciliation_links (left_source, left_id);
CREATE INDEX IF NOT EXISTS idx_reconciliation_links_right ON reconciliation_links (right_source, right_id);

-- 7. Reconciliation Exceptions
CREATE TABLE IF NOT EXISTS reconciliation_exceptions (
    exception_id SERIAL PRIMARY KEY,
    source VARCHAR(10) NOT NULL CHECK (source IN ('sap', 'tally', 'bank')),
    record_id VARCHAR(50) NOT NULL,
    exception_type VARCHAR(25) NOT NULL CHECK (exception_type IN ('unmatched', 'duplicate', 'amount_mismatch', 'needs_review')),
    note TEXT NOT NULL,
    CONSTRAINT uq_exception_record UNIQUE (source, record_id)
);

