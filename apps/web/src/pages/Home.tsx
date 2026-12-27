import { money, siteLabel, useData, useWorkspace } from '../api';
import { Problem, Section, Table, Title } from '../ui';

type Overview = { waiting: { key: string; label: string; count: number }[]; sites: { id: string; code: string; name: string; address: string; type: string; salesToday: string; stockValue: string; expiring: number; quarantined: number; lowStock: number }[] };
export function Home() {
  const { me, can, go } = useWorkspace(), { data, error } = useData<Overview>('/overview'), waiting = data?.waiting.filter(w => w.count) || [];
  const showSales = can('sale.view'), showCost = can('cost.view');
  return <><Title title={`Hello, ${me.name.split(' ')[0]}`} text="What needs you, and how each site is doing."/><Problem text={error}/>
    {data && (data.waiting.length > 0 ? waiting.length ? <div className="todo-grid">{waiting.map(w => <button key={w.label} className="todo" onClick={() => go(w.key)}><strong>{w.count}</strong><span>{w.label}</span></button>)}</div> : <p className="all-clear">Nothing is waiting for you.</p>
      : <div className="todo-grid">{can('sale.create') && <button className="todo" onClick={() => go('till')}><strong>Till</strong><span>Open a shift or make a sale</span></button>}{can('product.view') && <button className="todo" onClick={() => go('products')}><strong>Find a product</strong><span>Search by ingredient, strength, brand or form, and see which pharmacy has it</span></button>}{can('user.manage') && <button className="todo" onClick={() => go('people')}><strong>People & roles</strong><span>Add people and choose what they can do</span></button>}</div>)}
    {data && data.sites.length > 0 && <Section title="Sites today" text="Stock value is at cost. Expiring means within 90 days."><Table head={['Site', ...(showSales ? ['Sales today'] : []), ...(showCost ? ['Stock value'] : []), 'At reorder level', 'Batches expiring', 'Units in quarantine']} rows={data.sites.map(s => ({ key: s.id, cells: [<strong>{siteLabel(s)}</strong>, ...(showSales ? [s.type === 'PHARMACY' ? money(s.salesToday) : 'No till'] : []), ...(showCost ? [money(s.stockValue)] : []), s.lowStock || 'None', s.expiring || 'None', s.quarantined.toLocaleString()] }))}/></Section>}</>;
}
