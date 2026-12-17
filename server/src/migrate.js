import 'dotenv/config';
import { pool } from './db.js';

const DB = process.env.DB_NAME || 'nngasu_platform';
const has = async (sql, params) => (await pool.query(sql, params))[0].length > 0;
const hasColumn = (t, c) => has('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?', [DB, t, c]);
const hasIndex = (t, i) => has('SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND INDEX_NAME=?', [DB, t, i]);
const addColumn = async (t, c, def) => { if (!(await hasColumn(t, c))) await pool.query(`ALTER TABLE \`${t}\` ADD COLUMN \`${c}\` ${def}`); };
const addIndex = async (t, i, def) => { if (!(await hasIndex(t, i))) await pool.query(`ALTER TABLE \`${t}\` ADD ${def}`); };

const migrations = [
  ['2026-12-17-schedule-lesson-type', async () => addColumn('schedule_entries', 'lesson_type', "ENUM('lecture','practice','lab') NOT NULL DEFAULT 'lecture'")],
  ['2026-12-17-user-email-verification', async () => {
    const fresh = !(await hasColumn('users', 'email_verified_at'));
    await addColumn('users', 'email_verified_at', 'DATETIME NULL');
    if (fresh) await pool.query('UPDATE users SET email_verified_at=created_at WHERE email_verified_at IS NULL');
  }],
  ['2026-12-17-submission-file-attempt', async () => addColumn('submission_files', 'attempt_number', 'INT UNSIGNED NOT NULL DEFAULT 1')],
  ['2026-12-17-message-soft-delete', async () => addColumn('messages', 'deleted_at', 'DATETIME NULL')],
  ['2026-12-17-unique-group-chat', async () => {
    const [dups] = await pool.query("SELECT group_id,MIN(id) keep_id FROM chats WHERE chat_type='group' AND group_id IS NOT NULL GROUP BY group_id HAVING COUNT(*)>1");
    for (const d of dups) {
      const [others] = await pool.query("SELECT id FROM chats WHERE chat_type='group' AND group_id=? AND id<>?", [d.group_id, d.keep_id]);
      for (const o of others) {
        await pool.query('UPDATE messages SET chat_id=? WHERE chat_id=?', [d.keep_id, o.id]);
        await pool.query('INSERT IGNORE INTO chat_members(chat_id,user_id) SELECT ?,user_id FROM chat_members WHERE chat_id=?', [d.keep_id, o.id]);
        await pool.query('DELETE FROM chats WHERE id=?', [o.id]);
      }
    }
    await addIndex('chats', 'uq_chat_group', 'UNIQUE KEY uq_chat_group (chat_type, group_id)');
  }],
];

try {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(120) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB');
  // Tables introduced after the first release are created by schema.sql (CREATE TABLE IF NOT EXISTS); re-run it safely here.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const schema = readFileSync(fileURLToPath(new URL('../sql/schema.sql', import.meta.url)), 'utf8')
    .split(/;\s*\n/).map((x) => x.trim()).filter((x) => /^CREATE TABLE IF NOT EXISTS (journal_grades|grade_history|auth_tokens)/i.test(x));
  for (const stmt of schema) await pool.query(stmt);
  const [done] = await pool.query('SELECT name FROM schema_migrations');
  const applied = new Set(done.map((r) => r.name));
  for (const [name, fn] of migrations) {
    if (applied.has(name)) continue;
    await fn();
    await pool.query('INSERT INTO schema_migrations(name) VALUES(?)', [name]);
    console.log('Применена миграция:', name);
  }
  console.log('База данных актуальна.');
} catch (e) {
  console.error('Ошибка миграции:', e.message);
  process.exitCode = 1;
} finally { await pool.end(); }
