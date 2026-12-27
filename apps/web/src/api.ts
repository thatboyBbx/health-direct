/// <reference types="vite/client" />
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const staffTest = import.meta.env.MODE === 'staff-test';
const base = staffTest ? '/api' : 'http://127.0.0.1:3107', tokenKey = 'hd-token';
export const session = { get: () => sessionStorage.getItem(tokenKey) || '', set: (token: string) => sessionStorage.setItem(tokenKey, token), clear: () => sessionStorage.removeItem(tokenKey) };

/** `background` marks a screen refreshing itself, so that it does not keep an unattended session open. */
export async function call<T = any>(path: string, method = 'GET', data?: unknown, background = false): Promise<T> {
  let response: Response;
  try { response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(background ? { 'X-Background': '1' } : {}), ...(session.get() ? { Authorization: `Bearer ${session.get()}` } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) }); }
  catch { throw new Error('Cannot reach the server. Check the connection and try again.'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && session.get()) { session.clear(); window.dispatchEvent(new Event('signed-out')); }
    throw new Error(result.message || 'Something went wrong.');
  }
  return result;
}

// ── Types ──
export type SiteType = 'WAREHOUSE' | 'PHARMACY' | 'CLINIC' | 'DENTAL' | 'LAB';
export type Site = { id: string; code: string; name: string; type: SiteType; address: string; phone: string | null; hours: string | null; licenceNo: string | null; mapsUrl: string | null; isActive: boolean };
export type Me = { id: string; name: string; email: string; mustChangePassword: boolean; onDutySiteId: string | null; assignments: { siteId: string | null; roleKey: string; roleName: string; permissions: string[] }[] };
export type Pack = { id: string; name: string; unitsPerPack: number; barcode: string | null; price: string | null };
export type Product = { id: string; name: string; brandName: string | null; strength: string; dosageForm: string; unit: string; category: string; productType: string; supplyCategory: string; taxCategoryId: string | null; taxCategory: { name: string; ratePercent: string } | null; registrationNo: string | null; isActive: boolean; aliases: string[]; ingredients: { name: string; strengthValue: string; strengthUnit: string; perValue: string | null; perUnit: string | null }[]; packs: Pack[]; availability: Record<string, number>; description: string; isCommon: boolean };
export type Batch = { batchId: string; batchNumber: string; expiryDate: string; status: 'AVAILABLE' | 'QUARANTINED'; onHand: number; reserved: number; daysLeft: number; unitCost?: string | null };
export type StockRow = { id: string; name: string; brandName: string | null; strength: string; unit: string; dosageForm: string; reorderPoint: number | null; available: number; reserved: number; quarantined: number; batches: Batch[] };

// ── Who is signed in, and where they are working ──
export type Workspace = { me: Me; sites: Site[]; siteId: string; can: (permission: string, siteId?: string) => boolean; go: (page: string) => void; refreshMe: () => Promise<void> };
export const WorkspaceContext = createContext<Workspace>(null!);
export const useWorkspace = () => useContext(WorkspaceContext);
export const allowed = (me: Me, permission: string, siteId?: string) => me.assignments.some(a => a.permissions.includes(permission) && (a.siteId === null || !siteId || a.siteId === siteId));

/** Loads a path and reloads it on demand. A blank path loads nothing. */
export function useData<T>(path: string) {
  // Tag each response so a new query never renders the previous patient's or queue's data.
  const [result, setResult] = useState<{ path: string; data: T | null; error: string } | null>(null);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    if (!path) { setResult(null); return; }
    try {
      const data = await call<T>(path);
      if (generation.current === request) setResult({ path, data, error: '' });
    } catch (e) {
      if (generation.current === request) setResult({ path, data: null, error: (e as Error).message });
    }
  }, [path]);
  useEffect(() => { void reload(); return () => { generation.current++; }; }, [reload]);
  const current = result?.path === path ? result : null;
  return { data: current?.data ?? null, error: current?.error ?? '', reload };
}
/** Keeps a path fresh while the page is open. */
export function useLive<T>(path: string, every = 4000) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState('');
  const reload = useCallback(async () => { if (!path) { setData(null); return; } try { setData(await call<T>(path, 'GET', undefined, true)); setError(''); } catch (e) { setError((e as Error).message); } }, [path]);
  useEffect(() => { void reload(); if (!path) return; const timer = setInterval(() => void reload(), every); return () => clearInterval(timer); }, [reload, path, every]);
  return { data, error, reload };
}
/** Waits for typing to pause before searching. */
export function useDelayed<T>(value: T, delay = 250) { const [settled, setSettled] = useState(value); useEffect(() => { const timer = setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer); }, [value, delay]); return settled; }

// ── Display ──
export const toCents = (value: string | number | null | undefined) => Math.round(Number(value || 0) * 100);
export const fromCents = (cents: number) => (cents / 100).toFixed(2);
export const money = (value: string | number | null | undefined, currency = 'USD') => { const n = Number(value || 0); return `${n < 0 ? '-' : ''}${currency === 'USD' ? '$' : 'ZiG '}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
export const words = (value: string) => { const text = value.toLowerCase().replaceAll('_', ' '); return text[0].toUpperCase() + text.slice(1); };
/** "1 tablet", "20 tablets", "300 ml" */
export const units = (count: number, unit: string) => `${count.toLocaleString()} ${count === 1 || /(^(ml|l|mg|g|kg)|s)$/i.test(unit) ? unit : `${unit}s`}`;
export const siteTypeLabel: Record<string, string> = { WAREHOUSE: 'Warehouse', PHARMACY: 'Pharmacy', CLINIC: 'Clinic', DENTAL: 'Dental clinic', LAB: 'Laboratory' };
export const when = (value: string) => new Date(value).toLocaleString('en-GB', { timeZone: 'Africa/Harare', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const onDate = (value: string) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
export const todayText = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
export const productLabel = (p: { name: string; strength: string; brandName?: string | null }) => `${p.name} ${p.strength}`.trim() + (p.brandName ? ` (${p.brandName})` : '');
export const siteLabel = (s: { code: string; name: string; address?: string }) => `${s.code} · ${s.name}${s.address && s.address !== 'To be confirmed' ? `, ${s.address}` : ''}`;
export const methodLabel: Record<string, string> = { CASH: 'Cash', MOBILE_MONEY: 'Mobile money', CARD: 'Card', MEDICAL_AID: 'Medical aid', ACCOUNT: 'Shop account' };
export const statusLabel: Record<string, string> = { REQUESTED: 'Waiting for supplier', QUOTED: 'Quoted', APPROVED: 'Confirmed, stock reserved', REJECTED: 'Rejected', CANCELLED: 'Cancelled', DISPATCHED: 'On the way', RECEIVED: 'Received', FULFILLED: 'Fulfilled', PENDING: 'Waiting for approval', READY: 'Ready at the till', COMPLETED: 'Completed' };
