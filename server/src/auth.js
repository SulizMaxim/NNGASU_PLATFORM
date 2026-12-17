import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { pool } from './db.js';

export const pwVersion = (hash) => crypto.createHash('sha256').update(hash).digest('hex').slice(0, 12);

export function signToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role, pv: pwVersion(user.password_hash) }, config.jwtSecret, { expiresIn: '8h' });
}

export async function requireAuth(req, res, next) {
  const token = req.cookies?.nngasu_session;
  if (!token) return res.status(401).json({ error: 'Требуется авторизация' });
  let payload;
  try { payload = jwt.verify(token, config.jwtSecret); }
  catch { return res.status(401).json({ error: 'Сессия истекла. Войдите снова.' }); }
  try {
    const [rows] = await pool.execute('SELECT id,role,status,password_hash FROM users WHERE id=?', [Number(payload.sub)]);
    const u = rows[0];
    if (!u || u.status !== 'active' || pwVersion(u.password_hash) !== payload.pv) return res.status(401).json({ error: 'Сессия недействительна. Войдите снова.' });
    req.auth = { userId: Number(u.id), role: u.role };
    next();
  } catch (e) { next(e); }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) return res.status(403).json({ error: 'Недостаточно прав' });
    next();
  };
}
