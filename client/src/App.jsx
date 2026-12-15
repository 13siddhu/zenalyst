import { useEffect, useState, useMemo } from 'react';

const formatINR = (val) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number(val) || 0);

const badgeColors = {
  unmatched: { bg: '#fef3c7', text: '#92400e' },
  duplicate: { bg: '#fee2e2', text: '#991b1b' },
  amount_mismatch: { bg: '#ffedd5', text: '#9a3412' },
  needs_review: { bg: '#e0e7ff', text: '#3730a3' },
};

const cardStyle = {
  background: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: '8px',
  padding: '16px',
  boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
};

export default function App() {
  const [data, setData] = useState(null);
  const [selectedMonth, setSelectedMonth] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [monthFilterEx, setMonthFilterEx] = useState('selected');
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch('/api/overview')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        setData(json);
        if (json.months && json.months.length > 0) {
          setSelectedMonth(json.months[0]);
        }
      })
      .catch((err) => setError(err.message));
  }, []);

  const filteredExceptions = useMemo(() => {
    if (!data?.exceptions) return [];
    return data.exceptions.filter((ex) => {
      if (monthFilterEx === 'selected' && selectedMonth && ex.fiscal_month !== selectedMonth) {
        return false;
      }
      if (typeFilter !== 'all' && ex.exception_type !== typeFilter) return false;
      if (sourceFilter !== 'all' && ex.source !== sourceFilter) return false;
      return true;
    });
  }, [data, selectedMonth, typeFilter, sourceFilter, monthFilterEx]);

  if (error) {
    return <div style={{ padding: '2rem', color: '#dc2626' }}>Failed to load MIS data: {error}</div>;
  }
  if (!data) {
    return <div style={{ padding: '2rem' }}>Loading Zenalyst Mini MIS Dashboard...</div>;
  }

  const mis = data.misByMonth[selectedMonth] || {};

  const kpis = [
    { label: 'Revenue (Net)', value: formatINR(mis.revenue) },
    { label: 'Expenses (Net)', value: formatINR(mis.expenses) },
    { label: 'Net Cash Flow', value: formatINR(mis.net_cash_flow) },
    { label: 'Closing Bank Balance', value: formatINR(mis.closing_bank_balance) },
    { label: 'Receivables Outstanding', value: formatINR(mis.receivables_outstanding) },
    { label: 'Payables Outstanding', value: formatINR(mis.payables_outstanding) },
    { label: 'Unreconciled Count', value: String(mis.unreconciled_count ?? 0) },
    { label: 'Unreconciled Amount', value: formatINR(mis.unreconciled_amount) },
  ];

  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '24px' }}>
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '24px',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Zenalyst Mini MIS Dashboard</h1>
          <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: '0.875rem' }}>
            3-Way Financial Reconciliation (SAP, Tally &amp; Bank)
          </p>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
          Fiscal Month:
          <select
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
          >
            {data.months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </header>

      {/* KPI Cards */}
      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '16px',
          marginBottom: '28px',
        }}
      >
        {kpis.map((k) => (
          <div key={k.label} style={cardStyle}>
            <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '6px' }}>{k.label}</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{k.value}</div>
          </div>
        ))}
      </section>

      {/* 3-Month Financial Trend */}
      <section style={{ ...cardStyle, marginBottom: '28px', overflowX: 'auto' }}>
        <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Monthly Financial Trend</h2>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
              <th style={{ padding: '8px' }}>Month</th>
              <th style={{ padding: '8px' }}>Revenue</th>
              <th style={{ padding: '8px' }}>Expenses</th>
              <th style={{ padding: '8px' }}>Net Cash Flow</th>
              <th style={{ padding: '8px' }}>Closing Bank</th>
              <th style={{ padding: '8px' }}>Receivables</th>
              <th style={{ padding: '8px' }}>Payables</th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((m) => {
              const row = data.misByMonth[m];
              return (
                <tr key={m} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px', fontWeight: 600 }}>{m}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.revenue)}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.expenses)}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.net_cash_flow)}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.closing_bank_balance)}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.receivables_outstanding)}</td>
                  <td style={{ padding: '8px' }}>{formatINR(row.payables_outstanding)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* Top 5 Vendors */}
      <section style={{ ...cardStyle, marginBottom: '28px' }}>
        <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Top 5 Vendors ({selectedMonth})</h2>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
              <th style={{ padding: '8px' }}>#</th>
              <th style={{ padding: '8px' }}>Vendor</th>
              <th style={{ padding: '8px', textAlign: 'right' }}>Net Purchase Amount</th>
            </tr>
          </thead>
          <tbody>
            {(mis.top_5_vendors || []).map((v, idx) => (
              <tr key={v.vendor} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={{ padding: '8px' }}>{idx + 1}</td>
                <td style={{ padding: '8px' }}>{v.vendor}</td>
                <td style={{ padding: '8px', textAlign: 'right', fontWeight: 600 }}>
                  {formatINR(v.net_amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Exceptions Table */}
      <section style={{ ...cardStyle, overflowX: 'auto' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            marginBottom: '12px',
          }}
        >
          <h2 style={{ margin: 0, fontSize: '1.1rem' }}>
            Reconciliation Exceptions ({filteredExceptions.length})
          </h2>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select
              value={monthFilterEx}
              onChange={(e) => setMonthFilterEx(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
            >
              <option value="selected">Selected Month ({selectedMonth})</option>
              <option value="all">All Months</option>
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
            >
              <option value="all">All Types</option>
              <option value="unmatched">unmatched</option>
              <option value="duplicate">duplicate</option>
              <option value="amount_mismatch">amount_mismatch</option>
              <option value="needs_review">needs_review</option>
            </select>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
            >
              <option value="all">All Sources</option>
              <option value="sap">sap</option>
              <option value="tally">tally</option>
              <option value="bank">bank</option>
            </select>
          </div>
        </div>

        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
              <th style={{ padding: '8px' }}>Source</th>
              <th style={{ padding: '8px' }}>Record ID</th>
              <th style={{ padding: '8px' }}>Month</th>
              <th style={{ padding: '8px' }}>Type</th>
              <th style={{ padding: '8px' }}>Note</th>
            </tr>
          </thead>
          <tbody>
            {filteredExceptions.map((ex) => {
              const badge = badgeColors[ex.exception_type] || { bg: '#f1f5f9', text: '#334155' };
              return (
                <tr key={`${ex.source}:${ex.record_id}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px', textTransform: 'uppercase', fontWeight: 600 }}>
                    {ex.source}
                  </td>
                  <td style={{ padding: '8px', fontFamily: 'monospace' }}>{ex.record_id}</td>
                  <td style={{ padding: '8px' }}>{ex.fiscal_month || '-'}</td>
                  <td style={{ padding: '8px' }}>
                    <span
                      style={{
                        background: badge.bg,
                        color: badge.text,
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                      }}
                    >
                      {ex.exception_type}
                    </span>
                  </td>
                  <td style={{ padding: '8px' }}>{ex.note}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

