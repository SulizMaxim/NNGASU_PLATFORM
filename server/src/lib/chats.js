import { pool } from '../db.js';

const db = (c) => c || pool;

async function systemUserId(c, fallback) {
  const [r] = await db(c).query("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id LIMIT 1");
  return r[0]?.id ?? fallback;
}

export async function ensureGroupChat(c, groupId, actorId) {
  const [g] = await db(c).execute('SELECT name FROM study_groups WHERE id=?', [groupId]);
  if (!g.length) return null;
  const title = `Группа ${g[0].name}`;
  const [ex] = await db(c).execute("SELECT id FROM chats WHERE chat_type='group' AND group_id=?", [groupId]);
  if (ex.length) {
    await db(c).execute('UPDATE chats SET title=? WHERE id=? AND title<>?', [title, ex[0].id, title]);
    return ex[0].id;
  }
  await db(c).execute("INSERT IGNORE INTO chats(chat_type,title,group_id,created_by) VALUES('group',?,?,?)", [title, groupId, await systemUserId(c, actorId)]);
  const [r] = await db(c).execute("SELECT id FROM chats WHERE chat_type='group' AND group_id=?", [groupId]);
  return r[0].id;
}

/** Состав группового чата = активные студенты группы + преподаватели с назначением на группу (+ добавленные администраторы). */
export async function syncGroupChat(c, groupId, actorId) {
  const chatId = await ensureGroupChat(c, groupId, actorId);
  if (!chatId) return null;
  await db(c).execute(`INSERT IGNORE INTO chat_members(chat_id,user_id)
    SELECT ?,u.id FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE sp.group_id=? AND u.status='active' AND u.role='student'`, [chatId, groupId]);
  await db(c).execute(`INSERT IGNORE INTO chat_members(chat_id,user_id)
    SELECT DISTINCT ?,u.id FROM users u JOIN teaching_assignments ta ON ta.teacher_id=u.id WHERE ta.group_id=? AND u.status='active' AND u.role='teacher'`, [chatId, groupId]);
  await db(c).execute(`DELETE cm FROM chat_members cm JOIN users u ON u.id=cm.user_id LEFT JOIN student_profiles sp ON sp.user_id=u.id
    WHERE cm.chat_id=? AND ((u.role='student' AND (sp.group_id IS NULL OR sp.group_id<>?)) OR u.status<>'active'
    OR (u.role='teacher' AND NOT EXISTS(SELECT 1 FROM teaching_assignments ta WHERE ta.teacher_id=u.id AND ta.group_id=?)))`, [chatId, groupId, groupId]);
  return chatId;
}

export async function syncTeachersChat(c, actorId) {
  const [ex] = await db(c).query("SELECT id FROM chats WHERE chat_type='teachers' ORDER BY id LIMIT 1");
  let id = ex[0]?.id;
  if (!id) {
    const [r] = await db(c).execute("INSERT INTO chats(chat_type,title,created_by) VALUES('teachers','Все преподаватели',?)", [await systemUserId(c, actorId)]);
    id = r.insertId;
  }
  await db(c).execute("INSERT IGNORE INTO chat_members(chat_id,user_id) SELECT ?,id FROM users WHERE role='teacher' AND status='active'", [id]);
  await db(c).execute("DELETE cm FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=? AND u.role='teacher' AND u.status<>'active'", [id]);
  return id;
}

/** Убирает студента из чатов чужих групп (история сообщений сохраняется) и добавляет в чат своей группы. */
export async function syncStudent(c, userId, actorId) {
  const [p] = await db(c).execute('SELECT group_id FROM student_profiles WHERE user_id=?', [userId]);
  const groupId = p[0]?.group_id ?? null;
  if (!groupId) {
    await db(c).execute("DELETE cm FROM chat_members cm JOIN chats ch ON ch.id=cm.chat_id WHERE cm.user_id=? AND ch.chat_type='group'", [userId]);
    return null;
  }
  await db(c).execute("DELETE cm FROM chat_members cm JOIN chats ch ON ch.id=cm.chat_id WHERE cm.user_id=? AND ch.chat_type='group' AND ch.group_id<>?", [userId, groupId]);
  return syncGroupChat(c, groupId, actorId);
}

export async function syncTeacher(c, userId, actorId) {
  await syncTeachersChat(c, actorId);
  const [groups] = await db(c).execute('SELECT DISTINCT group_id FROM teaching_assignments WHERE teacher_id=?', [userId]);
  for (const g of groups) await syncGroupChat(c, g.group_id, actorId);
  await db(c).execute(`DELETE cm FROM chat_members cm JOIN chats ch ON ch.id=cm.chat_id WHERE cm.user_id=? AND ch.chat_type='group'
    AND NOT EXISTS(SELECT 1 FROM teaching_assignments ta WHERE ta.teacher_id=? AND ta.group_id=ch.group_id)`, [userId, userId]);
}

export async function syncUser(c, { id, role }, actorId) {
  if (role === 'student') return syncStudent(c, id, actorId);
  if (role === 'teacher') return syncTeacher(c, id, actorId);
  return null;
}

export async function syncAll(actorId = null) {
  const [groups] = await pool.query('SELECT id FROM study_groups');
  for (const g of groups) await syncGroupChat(null, g.id, actorId);
  const [[t]] = await pool.query("SELECT COUNT(*) n FROM users WHERE role='teacher' AND status='active'");
  if (t.n) await syncTeachersChat(null, actorId);
}

const SAME_PLACE = `(sp.department_id=(SELECT department_id FROM teacher_profiles WHERE user_id=?)
  OR sp.group_id IN (SELECT group_id FROM teaching_assignments WHERE teacher_id=?))`;

/** Может ли пользователь написать targetId личным сообщением. */
export async function canMessage(auth, targetId) {
  if (Number(targetId) === Number(auth.userId)) return false;
  const [t] = await pool.execute("SELECT id,role FROM users WHERE id=? AND status='active'", [targetId]);
  if (!t.length) return false;
  if (auth.role === 'admin' || t[0].role === 'admin') return true;
  if (auth.role === 'teacher' && t[0].role === 'teacher') return true;
  if (auth.role === 'teacher' && t[0].role === 'student') {
    const [ok] = await pool.execute(`SELECT 1 FROM student_profiles sp WHERE sp.user_id=? AND ${SAME_PLACE} LIMIT 1`, [targetId, auth.userId, auth.userId]);
    return ok.length > 0;
  }
  if (auth.role === 'student' && t[0].role === 'teacher') {
    const [ok] = await pool.execute(`SELECT 1 FROM student_profiles sp WHERE sp.user_id=? AND ${SAME_PLACE} LIMIT 1`, [auth.userId, targetId, targetId]);
    return ok.length > 0;
  }
  return false;
}
