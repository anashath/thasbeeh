import { fmt } from '../lib/money.js';

export function Page({ title, actions, children, narrow }) {
  return (
    <section className={narrow ? 'page narrow' : 'page'}>
      <header className="page-head"><h1>{title}</h1><div className="actions">{actions}</div></header>
      {children}
    </section>
  );
}

export function ErrorBox({ error, onClose }) {
  if (!error) return null;
  return (
    <div className="error" role="alert">
      <strong>{error.status === 403 ? 'Not allowed' : error.status === 422 ? 'Rejected by accounting rules' : 'Error'}</strong>
      <span>{error.message}</span>
      {error.issues?.length > 0 && <ul>{error.issues.map((i, k) => <li key={k}>{i.path}: {i.message}</li>)}</ul>}
      {error.details?.length > 0 && <ul>{error.details.map((d, k) => <li key={k}>row {d.row}: {d.message}</li>)}</ul>}
      {onClose && <button className="link" onClick={onClose}>dismiss</button>}
    </div>
  );
}

export const Loading = ({ what = 'Loading' }) => <p className="muted" role="status">{what}…</p>;
export const Empty = ({ children }) => <p className="empty">{children}</p>;

export function Badge({ status }) {
  return <span className={`badge b-${status}`}>{status}</span>;
}

export const Money = ({ v }) => <span className="num">{fmt(v)}</span>;

export function Field({ label, children, hint }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** Generic table from rows. cols: [{key, label, num?, render?}] */
export function Table({ rows, cols, onRow, empty = 'Nothing here yet.' }) {
  if (!rows?.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{cols.map(c => <th key={c.key} className={c.num ? 'num' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'click' : ''}>
              {cols.map(c => <td key={c.key} className={c.num ? 'num' : ''}>{c.render ? c.render(r) : (c.num ? fmt(r[c.key]) : r[c.key] ?? '')}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const roleLabel = { owner: 'Owner', accountant: 'Accountant', clerk: 'Clerk', viewer: 'Viewer' };
