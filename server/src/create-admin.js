import bcrypt from 'bcryptjs';
import readline from 'node:readline/promises';
import { pool } from './db.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
try {
  const fullName = (process.env.ADMIN_NAME || (await rl.question('ФИО администратора: '))).trim();
  const email = (process.env.ADMIN_EMAIL || (await rl.question('Электронная почта: '))).trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || (await rl.question('Пароль (не менее 12 символов): '));
  if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Укажите ФИО и корректную почту.');
  if (password.length < 12) throw new Error('Пароль должен содержать не менее 12 символов.');
  const hash = await bcrypt.hash(password, 12);
  const [ex] = await pool.execute('SELECT id FROM users WHERE email=?', [email]);
  if (ex.length) {
    await pool.execute("UPDATE users SET full_name=?,password_hash=?,role='admin',status='active',email_verified_at=COALESCE(email_verified_at,NOW()) WHERE id=?", [fullName, hash, ex[0].id]);
    console.log('Учётная запись обновлена и назначена администратором.');
  } else {
    await pool.execute("INSERT INTO users(full_name,email,password_hash,role,status,email_verified_at) VALUES(?,?,?,'admin','active',NOW())", [fullName, email, hash]);
    console.log('Администратор создан.');
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally { rl.close(); await pool.end(); }
