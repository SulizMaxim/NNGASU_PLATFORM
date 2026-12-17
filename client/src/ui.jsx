import React from 'react';

export function Panel({ title, desc, actions, children }) {
  return (
    <section className="panel-card table-card">
      <div className="panel-heading">
        <div><h3>{title}</h3>{desc && <p>{desc}</p>}</div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Table({ cols, rows, empty = 'Записей пока нет', rowKey }) {
  if (!rows.length) return <div className="empty-state"><strong>{empty}</strong></div>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{cols.map((c) => <th key={c.label}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : r.id ?? i}>
              {cols.map((c) => <td key={c.label}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="admin-tabs">
      {tabs.map(([id, label, badge]) => (
        <button key={id} className={value === id ? 'active' : ''} onClick={() => onChange(id)}>
          {label}{badge ? <span className="count-badge">{badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

export const Badge = ({ tone = 'gray', children }) => <span className={`badge ${tone}`}>{children}</span>;

export function Select({ label, value, onChange, options, placeholder, required, disabled }) {
  return (
    <label>
      {label}
      <select required={required} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}

export function Field({ label, children }) {
  return <label>{label}{children}</label>;
}

export const Loading = ({ loading, error }) => (loading ? <div className="muted pad">Загрузка…</div> : error ? <div className="alert error">{error}</div> : null);
