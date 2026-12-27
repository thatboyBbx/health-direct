import { money, onDate, productLabel, units, useData } from '../api';
import { Empty, Modal, Problem } from '../ui';
import { Line } from './till/shared';

type Labels = { site: { name: string; address: string; phone: string | null }; number: number; date: string; pharmacist: string; patient: string; labels: { product: { id: string; name: string; brandName: string | null; strength: string; unit: string }; quantity: number; directions: string }[] };
/** One 70 × 35 mm sticker for each medicine. */
export function LabelsModal({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const { data, error } = useData<Labels>(`/orders/${orderId}/labels`);
  return <Modal title="Medicine labels" text="Printed at 70 × 35 mm, one for each medicine." onClose={onClose}><Problem text={error}/>{!data ? !error && <Empty>Loading…</Empty> : !data.labels.length ? <Empty>Nothing on this order has directions, so there is nothing to label.</Empty> : <div className="labels">{data.labels.map(l => <div className="med-label" key={l.product.id}><div><strong>{productLabel(l.product)}</strong><b>{units(l.quantity, l.product.unit)}</b></div><p>{l.directions}</p><div><strong>{data.patient}</strong><span>{onDate(data.date)}</span></div><small>No. {data.number}, {data.pharmacist}. {data.site.name}{data.site.phone ? `, ${data.site.phone}` : ''}</small><small>Keep out of reach of children.</small></div>)}</div>}
    <div className="actions"><button className="primary" disabled={!data?.labels.length} onClick={() => window.print()}>Print {data && data.labels.length > 1 ? `${data.labels.length} labels` : 'label'}</button></div></Modal>;
}
export function QuoteModal({ site, patient, lines, total, aid, onClose }: { site: string; patient: string; lines: Line[]; total: string; aid: string; onClose: () => void }) {
  return <Modal title="Quote" text="Nothing is dispensed and no stock is held." onClose={onClose}><div className="receipt"><div className="receipt-head"><strong>{site}</strong><span>Quote for {patient}</span><span>{onDate(new Date().toISOString())}</span></div>{lines.map(l => <div className="receipt-line" key={l.pack.id}><span>{l.packs} × {productLabel(l.product)}, {l.pack.name}</span><span>{money(Number(l.pack.price) * l.packs)}</span></div>)}<div className="receipt-line strong"><span>Total</span><span>{money(total)}</span></div>{Number(aid) > 0 && <><div className="receipt-line"><span>Medical aid pays</span><span>{money(aid)}</span></div><div className="receipt-line strong"><span>You pay</span><span>{money(Number(total) - Number(aid))}</span></div></>}<p className="receipt-note">A quote, not a receipt. Prices may change.</p></div><div className="actions"><button className="primary" onClick={() => window.print()}>Print quote</button></div></Modal>;
}
