import React, { useCallback, useEffect, useState } from 'react';
import { allowed, call, Me, session, Site, siteLabel, WorkspaceContext } from './api';
import { Field, Form, Problem } from './ui';
import { Home } from './pages/Home';
import { TillPage } from './pages/Till';
import { Receipts } from './pages/Receipts';
import { Customers } from './pages/Customers';
import { ClinicScripts } from './pages/ClinicScripts';
import { Register } from './pages/Register';
import { Dispensary } from './pages/Dispensary';
import { DutySwitch, PharmacistAlerts } from './pages/till/Review';
import { Stock } from './pages/Stock';
import { Orders } from './pages/Orders';
import { Approvals } from './pages/Approvals';
import { Products } from './pages/Products';
import { Prices } from './pages/Prices';
import { Reports } from './pages/Reports';
import { Discounts } from './pages/Discounts';
import { MedicalAids } from './pages/MedicalAids';
import { People } from './pages/People';
import { Sites } from './pages/Sites';
import { Audit } from './pages/Audit';
import { Profile, PasswordForm } from './pages/Profile';

type Page = { key: string; label: string; needs?: string[]; view: () => React.ReactNode };
const pages: Page[] = [
  { key: 'home', label: 'Home', view: () => <Home/> },
  { key: 'till', label: 'Till', needs: ['sale.create'], view: () => <TillPage/> },
  { key: 'receipts', label: 'Receipts & refunds', needs: ['sale.create', 'sale.view'], view: () => <Receipts/> },
  { key: 'prescriptions', label: 'Dispensary', needs: ['prescription.manage'], view: () => <Dispensary/> },
  { key: 'register', label: 'Drugs register', needs: ['prescription.manage'], view: () => <Register/> },
  { key: 'scripts', label: 'Prescriptions', needs: ['prescription.write'], view: () => <ClinicScripts/> },
  { key: 'customers', label: 'Customers', needs: ['sale.create', 'prescription.manage', 'account.manage', 'price.approve'], view: () => <Customers/> },
  { key: 'stock', label: 'Stock', needs: ['stock.view'], view: () => <Stock/> },
  { key: 'requests', label: 'Stock orders', needs: ['stock.request', 'stock.supply', 'stock.view'], view: () => <Orders/> },
  { key: 'approvals', label: 'Approvals', needs: ['stock.approve', 'price.approve', 'refund.approve', 'shift.approve'], view: () => <Approvals/> },
  { key: 'products', label: 'Products', needs: ['product.view'], view: () => <Products/> },
  { key: 'prices', label: 'Prices & rates', needs: ['price.manage', 'rate.manage'], view: () => <Prices/> },
  { key: 'aids', label: 'Medical aids', needs: ['aid.manage'], view: () => <MedicalAids/> },
  { key: 'reports', label: 'Sales report', needs: ['sale.view'], view: () => <Reports/> },
  { key: 'discounts', label: 'Discount log', needs: ['discount.view'], view: () => <Discounts/> },
  { key: 'people', label: 'People & roles', needs: ['user.view', 'user.manage'], view: () => <People/> },
  { key: 'sites', label: 'Sites & tills', view: () => <Sites/> },
  { key: 'audit', label: 'Audit trail', needs: ['audit.view'], view: () => <Audit/> },
  { key: 'profile', label: 'My account', view: () => <Profile/> },
];

export function App() {
  const [me, setMe] = useState<Me | null>(null), [sites, setSites] = useState<Site[]>([]), [loading, setLoading] = useState(!!session.get()), [error, setError] = useState(''), [page, setPage] = useState(''), [menuOpen, setMenuOpen] = useState(false);
  const [siteId, setSiteId] = useState(''), [login, setLogin] = useState({ email: '', password: '' });
  const load = useCallback(async () => {
    const person = await call<Me>('/auth/me'); setMe(person);
    if (!person.mustChangePassword) {
      const list = await call<Site[]>('/sites'); setSites(list);
      setSiteId(current => list.some(s => s.id === current) ? current : person.assignments.find(a => a.siteId)?.siteId || list.find(s => s.type === 'WAREHOUSE')?.id || '');
    }
  }, []);
  useEffect(() => {
    if (session.get()) load().catch(e => setError(e.message)).finally(() => setLoading(false));
    const out = () => { setMe(null); setPage(''); setSiteId(''); }; window.addEventListener('signed-out', out); return () => window.removeEventListener('signed-out', out);
  }, [load]);
  const signOut = async () => { try { await call('/auth/logout', 'POST'); } catch { /* clear this device even if the server is unreachable */ } session.clear(); window.dispatchEvent(new Event('signed-out')); };

  if (loading) return <div className="empty">Loading workspace…</div>;
  if (!me) return <div className="login-page"><div className="login-card"><div className="brand-mark">✚</div><h1>Health Direct</h1><p>Sign in to your workspace.</p><Problem text={error}/>
    <Form submit="Sign in" onSend={async () => { setError(''); const result = await call('/auth/login', 'POST', login); session.set(result.token); setLogin({ email: '', password: '' }); await load(); }}>
      <Field label="Email"><input type="email" required autoComplete="username" value={login.email} onChange={e => setLogin({ ...login, email: e.target.value })}/></Field><Field label="Password"><input type="password" required autoComplete="current-password" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })}/></Field></Form></div></div>;
  if (me.mustChangePassword) return <div className="login-page"><div className="login-card"><div className="brand-mark">✚</div><h1>Set a new password</h1><p>Replace your temporary password with one of at least 15 characters before you continue.</p><PasswordForm onDone={load}/><button type="button" className="secondary full" onClick={signOut}>Sign out</button></div></div>;

  const can = (permission: string, at?: string) => allowed(me, permission, at), visible = pages.filter(p => !p.needs || p.needs.some(n => can(n)));
  const searchOnly = can('product.view') && !can('stock.view') && !can('user.manage'), current = visible.find(p => p.key === page) || visible.find(p => p.key === (searchOnly ? 'products' : 'home'))!, groupWide = me.assignments.some(a => a.siteId === null);
  const mySites = sites.filter(s => s.isActive && (groupWide ? ['WAREHOUSE', 'PHARMACY'].includes(s.type) : me.assignments.some(a => a.siteId === s.id))), here = sites.find(s => s.id === siteId);
  return <WorkspaceContext.Provider value={{ me, sites, siteId, can, go: key => { setPage(key); window.scrollTo(0, 0); }, refreshMe: load }}><div className="shell">
    <aside className="sidebar" onKeyDown={e => { if (e.key === 'Escape') setMenuOpen(false); }}><div className="sidebar-heading"><div className="brand"><span className="brand-mark">✚</span><strong>Health Direct</strong></div><button type="button" className="menu-button" aria-expanded={menuOpen} aria-controls="workspace-menu" onClick={() => setMenuOpen(!menuOpen)}>Menu <span aria-hidden="true">{menuOpen ? '▴' : '▾'}</span></button></div>
      <div id="workspace-menu" className={menuOpen ? 'workspace-menu is-open' : 'workspace-menu'}><nav className="nav" aria-label="Workspace">{visible.map(p => <button key={p.key} className={p.key === current.key ? 'nav-active' : ''} aria-current={p.key === current.key ? 'page' : undefined} onClick={() => { setPage(p.key); setMenuOpen(false); window.scrollTo(0, 0); }}>{p.key === 'products' && searchOnly ? 'Find a product' : p.key === 'sites' && !can('till.manage') ? 'Sites' : p.label}</button>)}</nav>
        <div className="sidebar-bottom">{me.name}<br/><span>{[...new Set(me.assignments.map(a => a.roleName))].join(', ')}</span><button className="signout" onClick={signOut}>Sign out</button></div></div></aside>
    <main><header><div className="breadcrumb">{current.label}</div><DutySwitch/>{mySites.length > 1 && (can('stock.view') || can('sale.create')) ? <label className="site-switch"><span>Working at</span><select value={siteId} onChange={e => setSiteId(e.target.value)}>{mySites.map(s => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}</select></label> : here && !groupWide && <div className="header-badge">{siteLabel(here)}</div>}</header>
      <div className="content" key={`${current.key}-${siteId}`}>{current.view()}</div></main><PharmacistAlerts quiet={current.key === 'prescriptions'}/>
  </div></WorkspaceContext.Provider>;
}
