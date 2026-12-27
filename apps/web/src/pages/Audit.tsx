import React from 'react';
import { useState } from 'react';
import { useData, useDelayed, useWorkspace, when, words } from '../api';
import { Empty, Field, Pages, Problem, Section, Title } from '../ui';

type Event = { id: string; action: string; description: string; createdAt: string; actorName: string | null; details: unknown; actor: { name: string }; site: { code: string } | null };
function Details({ value }: { value: unknown }): React.ReactNode {
  if (value === null || value === undefined || value === '') return <span>None</span>;
  if (Array.isArray(value)) return <div className="audit-detail-list">{value.map((item, i) => <div className="audit-detail-item" key={i}><Details value={item}/></div>)}</div>;
  if (typeof value === 'object') return <dl className="audit-detail-fields">{Object.entries(value as object).map(([key, item]) => <div key={key}><dt>{key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ')}</dt><dd><Details value={item}/></dd></div>)}</dl>;
  return <span>{String(value)}</span>;
}
export function Audit() {
  const { sites } = useWorkspace(), [filter, setFilter] = useState({ q: '', action: '', siteId: '', from: '', to: '' }), [page, setPage] = useState(1), settled = useDelayed(filter), { data, error } = useData<{ events: Event[]; total: number; pageSize: number; actions: string[] }>(`/audit?${new URLSearchParams({ page: String(page), ...Object.fromEntries(Object.entries(settled).filter(([, v]) => v)) })}`), change = (part: object) => { setFilter({ ...filter, ...part }); setPage(1); };
  return <><Title title="Audit trail" text="Who did what, where and when. Records cannot be edited or deleted."/><Section><div className="filters"><Field label="Search"><input maxLength={100} value={filter.q} onChange={e => change({ q: e.target.value })}/></Field><Field label="Action"><select value={filter.action} onChange={e => change({ action: e.target.value })}><option value="">All</option>{data?.actions.map(a => <option key={a} value={a}>{words(a)}</option>)}</select></Field><Field label="Site"><select value={filter.siteId} onChange={e => change({ siteId: e.target.value })}><option value="">All</option>{sites.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></Field><Field label="From"><input type="date" value={filter.from} onChange={e => change({ from: e.target.value })}/></Field><Field label="To"><input type="date" value={filter.to} onChange={e => change({ to: e.target.value })}/></Field></div><Problem text={error}/>
    {data && !data.events.length ? <Empty>Nothing matches.</Empty> : data?.events.map(e => <article className="audit-event" key={e.id}><div className="audit-heading"><div><strong>{e.description}</strong><p>{e.actorName || e.actor.name}{e.site ? ` at ${e.site.code}` : ''}</p></div><time dateTime={e.createdAt}>{when(e.createdAt)}</time></div>{e.details != null && <details className="audit-details"><summary>Details</summary><div className="audit-detail-content"><Details value={e.details}/></div></details>}</article>)}{data && <Pages page={page} total={data.total} size={data.pageSize} onPage={setPage}/>}</Section></>;
}
