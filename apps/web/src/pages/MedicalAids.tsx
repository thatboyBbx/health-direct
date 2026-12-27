import { useState } from 'react';
import { money, Product, productLabel, useData } from '../api';
import { Empty, Field, Form, Modal, Problem, ProductPicker, Section, send, Status, Table, Title } from '../ui';
import { AidPlan, planText } from './till/shared';

type Price = { packId: string; label: string; amount: string };
type Draft = { id?: string; name: string; method: string; percent: string; capPeriod: string; capUsd: string; isActive: boolean; prices: Price[] };
const blank: Draft = { name: '', method: 'PERCENT', percent: '', capPeriod: '', capUsd: '', isActive: true, prices: [] }, plain = (value: string | null) => value === null ? '' : String(Number(value));
const toDraft = (p: AidPlan): Draft => ({ id: p.id, name: p.name, method: p.method, percent: plain(p.percent), capPeriod: p.capPeriod || '', capUsd: plain(p.capUsd), isActive: p.isActive, prices: p.prices.map(x => ({ packId: x.packId, label: `${productLabel(x.pack.product)}, ${x.pack.name}`, amount: Number(x.amount).toFixed(2) })) });
export function MedicalAids() {
  const { data, error, reload } = useData<AidPlan[]>('/medical-aids'), [draft, setDraft] = useState<Draft | null>(null);
  return <><Title title="Medical aids" text="How each medical aid pays. The pharmacist picks the aid, and the system works out the split."><button className="primary" onClick={() => setDraft(blank)}>Add medical aid</button></Title><Problem text={error}/>
    <Section><Table head={['Medical aid', 'Policy', 'Status', '']} empty="No medical aids yet. Add each one, with a separate entry for each package it offers." rows={data && data.map(p => ({ key: p.id, cells: [<strong>{p.name}</strong>, planText(p), <Status value={p.isActive ? 'ACTIVE' : 'INACTIVE'} text={p.isActive ? 'Accepted' : 'Not accepted'}/>, <button className="edit" onClick={() => setDraft(toDraft(p))}>Edit</button>] }))}/></Section>
    {draft && <PlanModal start={draft} onClose={() => setDraft(null)} onSaved={async () => { setDraft(null); await reload(); }}/>}</>;
}
function PlanModal({ start, onClose, onSaved }: { start: Draft; onClose: () => void; onSaved: () => Promise<void> }) {
  const [d, setD] = useState(start), set = (change: Partial<Draft>) => setD({ ...d, ...change }), money2 = { required: true, inputMode: 'decimal' as const, pattern: '\\d{1,8}(\\.\\d{1,2})?' };
  const add = (p: Product | null) => { if (p) set({ prices: [...d.prices, ...p.packs.filter(k => k.price && !d.prices.some(x => x.packId === k.id)).map(k => ({ packId: k.id, label: `${productLabel(p)}, ${k.name} (sells at ${money(k.price)})`, amount: '' }))] }); };
  return <Modal wide title={start.id ? `Edit ${start.name}` : 'Add medical aid'} text="Changes apply to new approvals. Orders already approved keep their split." onClose={onClose}><Form submit="Save medical aid" disabled={d.method === 'FIXED' && !d.prices.length} onSend={async () => { await send(start.id ? `/medical-aids/${start.id}` : '/medical-aids', { ...d, prices: d.prices.map(p => ({ packId: p.packId, amount: p.amount })) }, start.id ? 'PUT' : 'POST'); await onSaved(); }}>
    <Field label="Name, with the package if there are several"><input required maxLength={120} value={d.name} onChange={e => set({ name: e.target.value })}/></Field>
    <div className="form-row"><Field label="How it pays"><select value={d.method} onChange={e => set({ method: e.target.value })}><option value="PERCENT">A percentage of covered items</option><option value="FIXED">A fixed amount per medicine</option></select></Field>{d.method === 'PERCENT' && <Field label="Percentage"><input {...money2} value={d.percent} onChange={e => set({ percent: e.target.value })}/></Field>}</div>
    <div className="form-row"><Field label="Spending cap"><select value={d.capPeriod} onChange={e => set({ capPeriod: e.target.value })}><option value="">No cap</option><option value="SALE">For each sale</option><option value="MONTH">For each month</option><option value="YEAR">For each year</option></select></Field>{d.capPeriod && <Field label="Most it pays (USD)"><input {...money2} value={d.capUsd} onChange={e => set({ capUsd: e.target.value })}/></Field>}</div>
    {['MONTH', 'YEAR'].includes(d.capPeriod) && <small className="muted">Counted per member number across all pharmacies, from the 1st of the {d.capPeriod === 'MONTH' ? 'month' : 'year'}.</small>}
    {d.method === 'FIXED' && <><ProductPicker label="Add a medicine" value={null} onPick={add}/>{!d.prices.length ? <Empty>Add the medicines this aid pays for. Anything not listed is paid by the customer.</Empty> : <div className="aid-prices">{d.prices.map((p, i) => <div key={p.packId}><span>{p.label}</span><input {...money2} aria-label={`Amount paid for ${p.label}`} placeholder="Pays, USD" value={p.amount} onChange={e => set({ prices: d.prices.map((x, n) => n === i ? { ...x, amount: e.target.value } : x) })}/><button type="button" className="remove" onClick={() => set({ prices: d.prices.filter((_, n) => n !== i) })}>Remove</button></div>)}</div>}</>}
    <label className="check"><input type="checkbox" checked={d.isActive} onChange={e => set({ isActive: e.target.checked })}/>Accepted at our pharmacies</label></Form></Modal>;
}
