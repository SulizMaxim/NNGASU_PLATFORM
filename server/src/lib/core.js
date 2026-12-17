import { pool } from '../db.js';

export const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

export const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
export const intOrNull = (v) => { const n = num(v); return Number.isInteger(n) && n > 0 ? n : null; };
export const str = (v, max = 255) => String(v ?? '').trim().slice(0, max);

export async function notify(db, userId, type, title, body, targetUrl = null) {
  await (db || pool).execute('INSERT INTO notifications (user_id,notification_type,title,body,target_url) VALUES (?,?,?,?,?)', [userId, type, title, body ? String(body).slice(0, 500) : null, targetUrl]);
}
export async function notifyMany(db, userIds, type, title, body, targetUrl) {
  for (const id of new Set(userIds)) await notify(db, id, type, title, body, targetUrl);
}

export async function audit(req, action, entityType, entityId = null, details = null, db = pool) {
  try {
    await db.execute('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,ip_address) VALUES(?,?,?,?,?,?)',
      [req.auth?.userId ?? null, action, entityType, entityId, details ? JSON.stringify(details) : null, String(req.ip || '').slice(0, 45)]);
  } catch (e) { console.error('audit failed', e.message); }
}

export const GRADE_VALUES = ['2', '3', '4', '5', 'pass', 'fail'];

export function toSqlDateTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
export const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(v));

/** Верхняя (odd) / нижняя (even) неделя: отсчёт от недели, содержащей 1 сентября учебного года. */
export function weekTypeForDate(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const startYear = d.getUTCMonth() >= 8 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  const sept1 = new Date(Date.UTC(startYear, 8, 1));
  const monday = new Date(sept1);
  monday.setUTCDate(sept1.getUTCDate() - ((sept1.getUTCDay() + 6) % 7));
  const weeks = Math.floor((d - monday) / (7 * 24 * 3600 * 1000));
  return weeks % 2 === 0 ? 'odd' : 'even';
}
