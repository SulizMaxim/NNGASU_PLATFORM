import jwt from 'jsonwebtoken';
import 'dotenv/config';

const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) {
  throw new Error('JWT_SECRET must be set in server/.env and contain at least 32 characters.');
}

export function signToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, secret, { expiresIn: '8h' });
}

export function requireAuth(req, res, next) {
  const token = req.cookies?.nngasu_session;
  if (!token) return res.status(401).json({ error: 'Требуется авторизация' });
  try {
    const payload = jwt.verify(token, secret);
    req.auth = { userId: Number(payload.sub), role: payload.role };
    next();
  } catch {
    return res.status(401).json({ error: 'Сессия истекла. Войдите снова.' });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) return res.status(403).json({ error: 'Недостаточно прав' });
    next();
  };
}
