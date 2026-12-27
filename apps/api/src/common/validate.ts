import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

const bad = (message: string): never => { throw new BadRequestException(message); };
export type Input = Record<string, any>;

export function body(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('Invalid request body.');
  return value as Input;
}
export function str(value: unknown, label: string, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) bad(`${label} is required and must be at most ${max} characters.`);
  return (value as string).trim();
}
export const optional = (value: unknown, label: string, max = 1000) => value == null || value === '' ? null : str(value, label, max);
export function email(value: unknown) {
  const result = str(value, 'Email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) bad('Enter a valid email address.');
  return result;
}
export function newPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 15 || value.length > 128) bad('Password must contain 15–128 characters.');
  return value as string;
}
export function phone(value: unknown) {
  const result = optional(value, 'Phone', 40);
  if (result && !/^\+?[\d][\d\s()/-]{5,}$/.test(result)) bad('Enter a valid phone number.');
  return result;
}
export function int(value: unknown, label: string, min = 1, max = 1_000_000): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) bad(`${label} must be a whole number between ${min.toLocaleString('en-US')} and ${max.toLocaleString('en-US')}.`);
  return value as number;
}
/** Money and rates arrive as text so that nothing is lost to floating point. */
export function decimal(value: unknown, label: string, places = 2, min = '0'): Prisma.Decimal {
  if (typeof value !== 'string' || !new RegExp(`^\\d{1,10}(\\.\\d{1,${places}})?$`).test(value)) bad(`${label} must be a positive number with up to ${places} decimal places.`);
  const result = new Prisma.Decimal(value as string);
  if (result.lt(min)) bad(`${label} must be at least ${min}.`);
  return result;
}
export function oneOf<T extends string>(value: unknown, options: readonly T[], label: string): T {
  if (typeof value !== 'string' || !options.includes(value as T)) bad(`Choose a valid ${label}.`);
  return value as T;
}
export function list(value: unknown, label: string, min = 1, max = 200): Input[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) bad(`Add between ${min} and ${max} ${label}.`);
  return (value as unknown[]).map(body);
}
export function unique(values: string[], message: string) { if (new Set(values).size !== values.length) bad(message); }
export function date(value: unknown, label: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) bad(`Enter a valid ${label}.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) bad(`Enter a valid ${label}.`);
  return parsed;
}
export function page(value: unknown) {
  const result = value === undefined ? 1 : Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > 100_000) bad('Invalid page.');
  return result;
}

// ── Zimbabwe time (UTC+2, no daylight saving) ──
export const todayText = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
export const today = () => new Date(`${todayText()}T00:00:00.000Z`);
/** Turns two optional local dates into a UTC range that includes the whole last day. */
export function dateRange(from: unknown, to: unknown): { gte?: Date; lt?: Date } {
  const start = from ? new Date(date(from, 'start date').getTime() - 2 * 3600_000) : undefined;
  const end = to ? new Date(date(to, 'end date').getTime() + 22 * 3600_000) : undefined;
  if (start && end && start >= end) bad('Start date must not be after end date.');
  return { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) };
}
