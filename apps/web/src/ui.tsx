import React, { useEffect, useRef, useState } from 'react';
import { call, Product, productLabel, statusLabel, units, useData, useDelayed, useWorkspace, words } from './api';

export const Title = ({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) => <div className="title-row"><div><h1>{title}</h1>{text && <p>{text}</p>}</div>{children && <div className="title-actions">{children}</div>}</div>;
export const Problem = ({ text }: { text: string }) => text ? <div className="error" role="alert">{text}</div> : null;
export const Empty = ({ children }: { children: React.ReactNode }) => <div className="empty">{children}</div>;
export const Section = ({ title, text, action, children }: { title?: string; text?: string; action?: React.ReactNode; children: React.ReactNode }) => <section className="directory section-space">{title && <div className="directory-head"><div><h2>{title}</h2>{text && <p>{text}</p>}</div>{action}</div>}{children}</section>;
const tone: Record<string, string> = { APPROVED: 'approved', RECEIVED: 'approved', COMPLETED: 'approved', ACTIVE: 'approved', READY: 'quoted', DISPATCHED: 'quoted', REJECTED: 'rejected', CANCELLED: 'rejected', INACTIVE: 'rejected', QUARANTINED: 'rejected' };
export const Status = ({ value, text }: { value: string; text?: string }) => <span className={`status status-${tone[value] || 'waiting'}`}>{text || statusLabel[value] || words(value)}</span>;
export const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => <label>{label}{children}{hint && <small>{hint}</small>}</label>;

/** Rows of cells. On a phone each row becomes a small card with its column names. */
export function Table({ head, rows, empty = 'Nothing here yet.' }: { head: string[]; rows: { key: string; cells: React.ReactNode[] }[] | null; empty?: string }) {
  if (!rows) return <Empty>Loading…</Empty>;
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className="table-wrap"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows.map(r => <tr key={r.key}>{r.cells.map((c, i) => <td key={i} data-label={head[i]}>{c}</td>)}</tr>)}</tbody></table></div>;
}

export function Modal({ title, text, wide, onClose, children }: { title: string; text?: string; wide?: boolean; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    box.current?.querySelector<HTMLElement>('input:not([type=checkbox]),select,textarea')?.focus();
    document.addEventListener('keydown', key); return () => { document.removeEventListener('keydown', key); before?.focus?.(); };
  }, []);
  return <div className="overlay"><div ref={box} className={wide ? 'modal modal-wide' : 'modal'} role="dialog" aria-modal="true" aria-label={title}><div className="modal-head"><div><h2>{title}</h2>{text && <p>{text}</p>}</div><button type="button" className="close" onClick={onClose} aria-label="Close">×</button></div>{children}</div></div>;
}
/** A form that sends one request, shows its error in place, and cannot be sent twice. */
export function Form({ onSend, submit, children, disabled, danger, beside }: { onSend: () => Promise<unknown>; submit: string; children: React.ReactNode; /** Other choices, kept in view next to the main button. */ beside?: React.ReactNode; disabled?: boolean; danger?: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <form className="form" onSubmit={async e => { e.preventDefault(); if (busy) return; setBusy(true); setError(''); try { await onSend(); } catch (x) { setError((x as Error).message); setBusy(false); return; } setBusy(false); }}>
    {children}<Problem text={error}/><div className={beside ? 'actions pinned' : 'actions'}>{beside}<button className={danger ? 'primary danger' : 'primary'} disabled={busy || disabled}>{busy ? 'Please wait…' : submit}</button></div>
  </form>;
}
/** A button that sends one request and shows any error beside itself. */
export function Action({ children, onRun, className = 'secondary', disabled }: { children: React.ReactNode; onRun: () => Promise<unknown>; className?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return <span className="action"><button type="button" className={className} disabled={busy || disabled} onClick={async () => { setBusy(true); setError(''); try { await onRun(); } catch (e) { if (alive.current) setError((e as Error).message); } finally { if (alive.current) setBusy(false); } }}>{children}</button>{error && <small role="alert">{error}</small>}</span>;
}
export function ReasonModal({ title, text, submit, danger = true, onClose, onSend }: { title: string; text?: string; submit: string; danger?: boolean; onClose: () => void; onSend: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('');
  return <Modal title={title} text={text} onClose={onClose}><Form submit={submit} danger={danger} onSend={() => onSend(reason)}><Field label="Reason"><textarea required maxLength={300} value={reason} onChange={e => setReason(e.target.value)}/></Field></Form></Modal>;
}
export const Pages = ({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (page: number) => void }) => total > size ? <div className="audit-pagination"><button type="button" className="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button><span>Page {page} of {Math.ceil(total / size)}</span><button type="button" className="secondary" disabled={page * size >= total} onClick={() => onPage(page + 1)}>Next</button></div> : null;

/** Finds a product by any mix of name, ingredient, strength, brand, form or barcode. */
export function ProductPicker({ label = 'Product', value, onPick, showSite }: { label?: string; value: Product | null; onPick: (product: Product | null) => void; showSite?: string }) {
  const [query, setQuery] = useState(''), [open, setOpen] = useState(false), settled = useDelayed(query);
  const { data } = useData<{ products: Product[] }>(open && query === settled && settled.trim() ? `/products?q=${encodeURIComponent(settled)}` : '');
  if (value) return <div className="picked"><div><small>{label}</small><strong>{productLabel(value)}</strong><span>{words(value.dosageForm)}, counted in {value.unit}</span></div><button type="button" className="edit" onClick={() => { onPick(null); setQuery(''); }}>Change</button></div>;
  return <div className="product-search" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}><label>{label}<input value={query} autoComplete="off" placeholder="Name, strength, brand or barcode" onFocus={() => setOpen(true)} onChange={e => { setQuery(e.target.value); setOpen(true); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (data?.products.length === 1) onPick(data.products[0]); } }}/></label>
    {open && query.trim() && <div className="product-options">{data?.products.map(p => <button type="button" key={p.id} onClick={() => { onPick(p); setOpen(false); }}><strong>{productLabel(p)}</strong><span>{words(p.dosageForm)}{showSite ? `, ${units(p.availability[showSite] || 0, p.unit)} available` : ''}</span></button>)}{data && !data.products.length && <p>No product matches.</p>}</div>}</div>;
}
/** Every site of the given types, or only those where the person holds a permission. */
export function SiteSelect({ value, onChange, types, permission, blank, except }: { value: string; onChange: (id: string) => void; types?: string[]; permission?: string; blank?: string; except?: string }) {
  const { sites, can } = useWorkspace();
  return <select value={value} required={!blank} onChange={e => onChange(e.target.value)}><option value="">{blank || 'Choose a site'}</option>{sites.filter(s => s.isActive && s.id !== except && (!types || types.includes(s.type)) && (!permission || can(permission, s.id))).map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}, {s.address}</option>)}</select>;
}
export const send = (path: string, data?: unknown, method = 'POST') => call(path, method, data);
