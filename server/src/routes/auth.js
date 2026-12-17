import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { pool, tx } from '../db.js';
import { config } from '../config.js';
import { signToken, requireAuth } from '../auth.js';
import { asyncRoute, fail, str, audit } from '../lib/core.js';
import { resolvePlacement } from '../lib/placement.js';
import { syncStudent } from '../lib/chats.js';
import { sendMail } from '../lib/mail.js';

const router = Router();
const limiter = (limit) => rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'Слишком много попыток. Повторите позже.' } });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 10) fail(400, 'Пароль должен содержать не менее 10 символов.');
  if (password.length > 128) fail(400, 'Пароль слишком длинный.');
}

async function issueToken(db, userId, purpose, hours) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.execute('UPDATE auth_tokens SET used_at=NOW() WHERE user_id=? AND purpose=? AND used_at IS NULL', [userId, purpose]);
  await db.execute('INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at) VALUES(?,?,?,DATE_ADD(NOW(), INTERVAL ? HOUR))', [userId, purpose, sha(token), hours]);
  return token;
}
async function consumeToken(token, purpose) {
  const [rows] = await pool.execute('SELECT id,user_id FROM auth_tokens WHERE token_hash=? AND purpose=? AND used_at IS NULL AND expires_at>NOW()', [sha(String(token || '')), purpose]);
  if (!rows.length) fail(400, 'Ссылка недействительна или устарела.');
  await pool.execute('UPDATE auth_tokens SET used_at=NOW() WHERE id=?', [rows[0].id]);
  return rows[0].user_id;
}
async function sendVerification(user) {
  const token = await issueToken(pool, user.id, 'verify_email', 48);
  await sendMail(user.email, 'ННГАСУ: подтверждение электронной почты', `Здравствуйте, ${user.fullName}!\n\nДля подтверждения почты перейдите по ссылке:\n${config.appUrl}/?verify=${token}\n\nСсылка действует 48 часов.`);
}

const profileOf = async (userId, role) => {
  if (role === 'student') {
    const [r] = await pool.execute(`SELECT sp.faculty_id AS facultyId,sp.department_id AS departmentId,sp.direction_id AS directionId,sp.group_id AS groupId,g.name AS groupName
      FROM student_profiles sp LEFT JOIN study_groups g ON g.id=sp.group_id WHERE sp.user_id=?`, [userId]);
    return r[0] || {};
  }
  if (role === 'teacher') {
    const [r] = await pool.execute('SELECT faculty_id AS facultyId,department_id AS departmentId FROM teacher_profiles WHERE user_id=?', [userId]);
    return r[0] || {};
  }
  return {};
};
export const publicUser = async (u) => ({ id: u.id, fullName: u.full_name, email: u.email, role: u.role, ...(await profileOf(u.id, u.role)) });

router.get('/public/meta', asyncRoute(async (_req, res) => {
  const [faculties] = await pool.query('SELECT id,name FROM faculties ORDER BY name');
  const [departments] = await pool.query('SELECT id,faculty_id AS facultyId,name FROM departments ORDER BY name');
  const [directions] = await pool.query('SELECT id,faculty_id AS facultyId,code,name FROM study_directions ORDER BY name');
  const [groups] = await pool.query('SELECT id,direction_id AS directionId,name FROM study_groups ORDER BY name');
  res.json({ faculties, departments, directions, groups });
}));

router.post('/auth/register', limiter(30), asyncRoute(async (req, res) => {
  const b = req.body || {};
  const fullName = str(b.fullName, 160), email = str(b.email, 190).toLowerCase(), role = b.role;
  if (fullName.split(/\s+/).filter(Boolean).length < 2) fail(400, 'Укажите ФИО полностью (фамилия и имя обязательны).');
  if (!EMAIL.test(email)) fail(400, 'Укажите корректную электронную почту.');
  checkPassword(b.password);
  if (!['student', 'teacher'].includes(role)) fail(400, 'Допустимые роли: student или teacher.');
  const place = await resolvePlacement(b, role);
  const [existing] = await pool.execute('SELECT id FROM users WHERE email=?', [email]);
  if (existing.length) fail(409, 'Пользователь с такой почтой уже существует.');
  const hash = await bcrypt.hash(b.password, 12);
  const status = role === 'teacher' ? 'pending' : 'active';
  const verified = config.requireEmailVerification ? null : new Date();
  const userId = await tx(async (c) => {
    const [r] = await c.execute('INSERT INTO users (full_name,email,password_hash,role,status,email_verified_at) VALUES (?,?,?,?,?,?)', [fullName, email, hash, role, status, verified]);
    if (role === 'teacher') {
      await c.execute('INSERT INTO teacher_profiles (user_id,faculty_id,department_id) VALUES (?,?,?)', [r.insertId, place.facultyId, place.departmentId]);
      await c.execute("INSERT INTO registration_requests (user_id,status) VALUES (?, 'pending')", [r.insertId]);
    } else {
      await c.execute('INSERT INTO student_profiles (user_id,faculty_id,department_id,direction_id,group_id) VALUES (?,?,?,?,?)', [r.insertId, place.facultyId, place.departmentId, place.directionId, place.groupId]);
      await syncStudent(c, r.insertId, null);
    }
    return r.insertId;
  });
  if (config.requireEmailVerification) await sendVerification({ id: userId, email, fullName });
  const tail = config.requireEmailVerification ? ' Подтвердите почту по ссылке из письма.' : '';
  res.status(201).json({
    message: (role === 'teacher' ? 'Заявка отправлена администратору. Доступ откроется после подтверждения.' : 'Регистрация завершена. Можно войти.') + tail,
    status
  });
}));

router.post('/auth/login', limiter(30), asyncRoute(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) fail(400, 'Введите почту и пароль.');
  const [rows] = await pool.execute('SELECT id,full_name,email,password_hash,role,status,email_verified_at FROM users WHERE email=?', [String(email).trim().toLowerCase()]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(password), user.password_hash))) fail(401, 'Неверная почта или пароль.');
  if (user.status === 'pending') fail(403, 'Заявка преподавателя ещё не подтверждена администратором.');
  if (user.status !== 'active') fail(403, 'Учётная запись недоступна. Обратитесь к администратору.');
  if (config.requireEmailVerification && !user.email_verified_at) fail(403, 'Подтвердите электронную почту по ссылке из письма.');
  res.cookie('nngasu_session', signToken(user), { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000, path: '/' });
  res.json({ user: await publicUser(user) });
}));

router.post('/auth/logout', (_req, res) => {
  res.clearCookie('nngasu_session', { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: '/' });
  res.json({ message: 'Вы вышли из системы.' });
});

router.get('/auth/me', requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute('SELECT id,full_name,email,role FROM users WHERE id=?', [req.auth.userId]);
  res.json({ user: await publicUser(rows[0]) });
}));

router.post('/auth/verify-email', limiter(30), asyncRoute(async (req, res) => {
  const userId = await consumeToken(req.body?.token, 'verify_email');
  await pool.execute('UPDATE users SET email_verified_at=NOW() WHERE id=?', [userId]);
  res.json({ message: 'Почта подтверждена. Теперь можно войти.' });
}));

router.post('/auth/resend-verification', limiter(10), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute('SELECT id,full_name,email,email_verified_at FROM users WHERE email=?', [str(req.body?.email, 190).toLowerCase()]);
  if (config.requireEmailVerification && rows[0] && !rows[0].email_verified_at) await sendVerification({ id: rows[0].id, email: rows[0].email, fullName: rows[0].full_name });
  res.json({ message: 'Если такая почта зарегистрирована и не подтверждена, письмо отправлено повторно.' });
}));

router.post('/auth/forgot-password', limiter(10), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute("SELECT id,full_name,email FROM users WHERE email=? AND status IN ('active','pending')", [str(req.body?.email, 190).toLowerCase()]);
  if (rows[0]) {
    const token = await issueToken(pool, rows[0].id, 'reset_password', 2);
    await sendMail(rows[0].email, 'ННГАСУ: восстановление пароля', `Здравствуйте, ${rows[0].full_name}!\n\nДля задания нового пароля перейдите по ссылке:\n${config.appUrl}/?reset=${token}\n\nСсылка действует 2 часа. Если вы не запрашивали смену пароля, проигнорируйте письмо.`);
  }
  res.json({ message: 'Если такая почта зарегистрирована, на неё отправлена ссылка для восстановления пароля.' });
}));

router.post('/auth/reset-password', limiter(10), asyncRoute(async (req, res) => {
  checkPassword(req.body?.password);
  const userId = await consumeToken(req.body?.token, 'reset_password');
  await pool.execute('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(req.body.password, 12), userId]);
  await audit({ auth: { userId }, ip: req.ip }, 'password.reset', 'user', userId);
  res.json({ message: 'Пароль изменён. Войдите с новым паролем.' });
}));

router.post('/auth/change-password', requireAuth, limiter(20), asyncRoute(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  checkPassword(newPassword);
  const [rows] = await pool.execute('SELECT id,role,password_hash FROM users WHERE id=?', [req.auth.userId]);
  if (!(await bcrypt.compare(String(currentPassword || ''), rows[0].password_hash))) fail(400, 'Текущий пароль указан неверно.');
  const hash = await bcrypt.hash(newPassword, 12);
  await pool.execute('UPDATE users SET password_hash=? WHERE id=?', [hash, req.auth.userId]);
  res.cookie('nngasu_session', signToken({ id: rows[0].id, role: rows[0].role, password_hash: hash }), { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000, path: '/' });
  res.json({ message: 'Пароль изменён.' });
}));

export default router;
