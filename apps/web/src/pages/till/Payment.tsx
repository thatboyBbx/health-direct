import { useState } from 'react';
import { fromCents, methodLabel, money, toCents } from '../../api';
import { Field, Form, Modal, send } from '../../ui';
import { Receipt } from '../Receipts';
import { Rate } from './shared';

type Payment = { method: string; currency: string; amount: string; reference: string };
const ways = ['CASH', 'MOBILE_MONEY', 'CARD', 'ACCOUNT'];
export function PaymentModal({ total, aid, aidName, body, rates, credit, first = 'CASH', onClose, onSold }: { total: number; aid: number; aidName?: string | null; body: object; rates: Rate[]; credit: number | null; first?: string; onClose: () => void; onSold: (sale: Receipt) => void }) {
  const due = total - aid, blank = (method = 'CASH', amount = ''): Payment => ({ method, currency: 'USD', amount, reference: '' });
  // The key stays the same if the cashier retries, so a lost reply can never create a second sale.
  const [key] = useState(() => crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`), [payments, setPayments] = useState<Payment[]>([first === 'ACCOUNT' ? blank('ACCOUNT', fromCents(Math.min(due, credit || 0))) : blank(first)]), [changeCurrency, setChangeCurrency] = useState('USD');
  const rate = (currency: string) => currency === 'USD' ? 1 : Number(rates.find(r => r.currency === currency)?.perUsd || 0), zig = rate('ZWG'), usd = (p: Payment) => rate(p.currency) ? toCents(Number(p.amount || 0) / rate(p.currency)) : 0;
  const paid = payments.reduce((n, p) => n + usd(p), 0), left = due - paid, set = (i: number, change: Partial<Payment>) => setPayments(payments.map((p, n) => n === i ? { ...p, ...change } : p));
  const fill = (i: number) => { const p = payments[i], owed = Math.max(0, due - (paid - usd(p))), r = rate(p.currency); set(i, { amount: r === 1 ? fromCents(owed) : (Math.ceil(owed * r) / 100).toFixed(2) }); };
  return <Modal title={`Customer pays ${money(fromCents(due))}`} text={zig ? `ZiG ${(due / 100 * zig).toFixed(2)} at today’s rate of ${zig}` : 'No ZiG rate is set, so take US dollars only.'} onClose={onClose}>
    {aid > 0 && <div className="split"><div><small>{aidName || 'Medical aid'} pays</small><strong>{money(fromCents(aid))}</strong></div><div><small>Customer pays</small><strong>{money(fromCents(due))}</strong></div></div>}
    <Form submit="Complete sale" disabled={left > 0} onSend={async () => onSold(await send('/sales', { ...body, idempotencyKey: key, total: fromCents(total), changeCurrency, payments: payments.filter(p => Number(p.amount)) }))}>
      {payments.map((p, i) => <div className="quote-line" key={i}><div className="form-row"><Field label="Method"><select value={p.method} onChange={e => set(i, { method: e.target.value, ...(e.target.value === 'ACCOUNT' ? { currency: 'USD' } : {}) })}>{ways.map(k => <option key={k} value={k} disabled={k === 'ACCOUNT' && credit === null}>{methodLabel[k]}{k === 'ACCOUNT' && credit !== null ? ` (${money(fromCents(credit))} left)` : ''}</option>)}</select></Field><Field label="Currency"><select value={p.currency} disabled={p.method === 'ACCOUNT'} onChange={e => set(i, { currency: e.target.value, amount: '' })}><option value="USD">USD</option><option value="ZWG" disabled={!zig}>ZiG</option></select></Field></div>
        <Field label="Amount"><div className="with-button"><input required={i === 0 && due > 0} inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" value={p.amount} onChange={e => set(i, { amount: e.target.value })}/><button type="button" className="secondary" onClick={() => fill(i)}>Exact</button></div></Field>
        {(p.method === 'CARD' || p.method === 'MOBILE_MONEY') && <Field label="Reference from the slip or message"><input required maxLength={80} value={p.reference} onChange={e => set(i, { reference: e.target.value })}/></Field>}
        {payments.length > 1 && <button type="button" className="remove" onClick={() => setPayments(payments.filter((_, n) => n !== i))}>Remove</button>}</div>)}
      <button type="button" className="secondary" onClick={() => setPayments([...payments, blank('CASH', left > 0 ? fromCents(left) : '')])}>Split with another method</button>
      <div className="total"><span>{left > 0 ? 'Still to pay' : 'Change'}</span><strong>{money(fromCents(Math.abs(left)))}</strong></div>
      {left < 0 && !!zig && <Field label="Give change in"><select value={changeCurrency} onChange={e => setChangeCurrency(e.target.value)}><option value="USD">US dollars</option><option value="ZWG">ZiG ({(-left / 100 * zig).toFixed(2)})</option></select></Field>}
    </Form></Modal>;
}
