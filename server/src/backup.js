import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.env.BACKUP_DIR || path.join(root, 'backups'));
const keep = Number(process.env.BACKUP_KEEP || 14);
fs.mkdirSync(outDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = path.join(outDir, `nngasu-${stamp}.sql`);
const args = ['--host', process.env.DB_HOST || '127.0.0.1', '--port', String(process.env.DB_PORT || 3306), '--user', process.env.DB_USER || 'root',
  '--single-transaction', '--routines', '--default-character-set=utf8mb4', process.env.DB_NAME || 'nngasu_platform'];

const dump = spawn(process.env.MYSQLDUMP_PATH || 'mysqldump', args, { env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' } });
const out = fs.createWriteStream(file);
dump.stdout.pipe(out);
let err = '';
dump.stderr.on('data', (d) => { err += d; });
dump.on('error', (e) => { console.error(`Не удалось запустить mysqldump (${e.message}). Укажите MYSQLDUMP_PATH в server/.env.`); process.exit(1); });
dump.on('close', (code) => {
  if (code !== 0) { fs.rmSync(file, { force: true }); console.error('mysqldump завершился с ошибкой:', err); process.exit(1); }
  const old = fs.readdirSync(outDir).filter((f) => /^nngasu-.*\.sql$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(outDir, f), { force: true });
  console.log(`Резервная копия БД сохранена: ${file}. Каталог загрузок server/uploads копируйте отдельно.`);
});
