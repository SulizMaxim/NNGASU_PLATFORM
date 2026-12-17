import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { pool, tx } from '../db.js';
import { requireAuth } from '../auth.js';
import { asyncRoute, fail, intOrNull, str, notify } from '../lib/core.js';
import { validateUpload } from '../lib/files.js';
import { syncUser, syncGroupChat, canMessage } from '../lib/chats.js';
import { uploadDir } from '../paths.js';
import { sendStored } from './homework.js';

const router = Router();
router.use(requireAuth);

async function requireMember(req, chatId) {
  const [m] = await pool.execute('SELECT c.id,c.chat_type,c.title,c.group_id FROM chat_members cm JOIN chats c ON c.id=cm.chat_id WHERE cm.chat_id=? AND cm.user_id=?', [chatId, req.auth.userId]);
  if (!m.length) fail(403, 'Нет доступа к чату');
  return m[0];
}

const UNREAD = `(SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id AND m.sender_id<>? AND m.deleted_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM message_reads r WHERE r.message_id=m.id AND r.user_id=?))`;

router.get('/chats', asyncRoute(async (req, res) => {
  await syncUser(null, { id: req.auth.userId, role: req.auth.role }, req.auth.userId);
  const uid = req.auth.userId;
  const [rows] = await pool.execute(`SELECT c.id,c.chat_type AS chatType,c.title,c.group_id AS groupId,g.name AS groupName,
    (SELECT u.full_name FROM chat_members cm2 JOIN users u ON u.id=cm2.user_id WHERE cm2.chat_id=c.id AND cm2.user_id<>? ORDER BY u.id LIMIT 1) AS peerName,
    (SELECT COUNT(*) FROM chat_members cm3 WHERE cm3.chat_id=c.id) AS membersCount,
    (SELECT CASE WHEN m.deleted_at IS NULL THEN COALESCE(NULLIF(m.body,''),'Вложение') ELSE 'Сообщение удалено' END FROM messages m WHERE m.chat_id=c.id ORDER BY m.id DESC LIMIT 1) AS lastMessage,
    (SELECT m.sent_at FROM messages m WHERE m.chat_id=c.id ORDER BY m.id DESC LIMIT 1) AS lastMessageAt,
    ${UNREAD} AS unreadCount
    FROM chats c JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=? LEFT JOIN study_groups g ON g.id=c.group_id
    ORDER BY FIELD(c.chat_type,'group','teachers','direct'),COALESCE((SELECT MAX(m.sent_at) FROM messages m WHERE m.chat_id=c.id),c.created_at) DESC`, [uid, uid, uid, uid]);
  res.json({ chats: rows.map((c) => ({ ...c, title: c.chatType === 'direct' ? c.peerName || c.title || 'Личный чат' : c.title })), unreadTotal: rows.reduce((s, c) => s + Number(c.unreadCount), 0) });
}));

router.get('/chat-contacts', asyncRoute(async (req, res) => {
  const uid = req.auth.userId;
  let contacts, groups;
  if (req.auth.role === 'teacher') {
    [contacts] = await pool.execute(`SELECT DISTINCT u.id,u.full_name AS fullName,u.email,'student' AS role,g.name AS groupName
      FROM users u JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN study_groups g ON g.id=sp.group_id
      WHERE u.role='student' AND u.status='active' AND (sp.department_id=(SELECT department_id FROM teacher_profiles WHERE user_id=?)
        OR sp.group_id IN (SELECT group_id FROM teaching_assignments WHERE teacher_id=?)) ORDER BY u.full_name`, [uid, uid]);
    [groups] = await pool.execute(`SELECT DISTINCT g.id,g.name FROM study_groups g WHERE g.id IN (SELECT group_id FROM teaching_assignments WHERE teacher_id=?)
      OR g.id IN (SELECT sp.group_id FROM student_profiles sp WHERE sp.department_id=(SELECT department_id FROM teacher_profiles WHERE user_id=?)) ORDER BY g.name`, [uid, uid]);
    const [t] = await pool.execute("SELECT id,full_name AS fullName,email,'teacher' AS role FROM users WHERE role='teacher' AND status='active' AND id<>? ORDER BY full_name", [uid]);
    contacts = [...contacts, ...t];
  } else if (req.auth.role === 'student') {
    [contacts] = await pool.execute(`SELECT DISTINCT u.id,u.full_name AS fullName,u.email,'teacher' AS role,
      (SELECT GROUP_CONCAT(DISTINCT s.name SEPARATOR ', ') FROM teaching_assignments ta JOIN subjects s ON s.id=ta.subject_id
        WHERE ta.teacher_id=u.id AND ta.group_id=(SELECT group_id FROM student_profiles WHERE user_id=?)) AS subjectName
      FROM users u LEFT JOIN teacher_profiles tp ON tp.user_id=u.id
      WHERE u.role='teacher' AND u.status='active' AND (tp.department_id=(SELECT department_id FROM student_profiles WHERE user_id=?)
        OR u.id IN (SELECT ta.teacher_id FROM teaching_assignments ta WHERE ta.group_id=(SELECT group_id FROM student_profiles WHERE user_id=?))) ORDER BY u.full_name`, [uid, uid, uid]);
    [groups] = await pool.execute('SELECT g.id,g.name FROM study_groups g JOIN student_profiles sp ON sp.group_id=g.id WHERE sp.user_id=?', [uid]);
  } else {
    [contacts] = await pool.execute("SELECT id,full_name AS fullName,email,role FROM users WHERE status='active' AND id<>? ORDER BY full_name", [uid]);
    [groups] = await pool.query('SELECT id,name FROM study_groups ORDER BY name');
  }
  res.json({ contacts, groups });
}));

router.post('/chats', asyncRoute(async (req, res) => {
  const groupId = intOrNull(req.body?.groupId), memberIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  if (groupId) {
    const [g] = await pool.execute('SELECT id FROM study_groups WHERE id=?', [groupId]);
    if (!g.length) fail(404, 'Группа не найдена');
    if (req.auth.role === 'student') {
      const [own] = await pool.execute('SELECT 1 FROM student_profiles WHERE user_id=? AND group_id=?', [req.auth.userId, groupId]);
      if (!own.length) fail(403, 'Студент может открывать только чат своей группы');
    } else if (req.auth.role === 'teacher') {
      const [ok] = await pool.execute(`SELECT 1 FROM study_groups g WHERE g.id=? AND (g.id IN (SELECT group_id FROM teaching_assignments WHERE teacher_id=?)
        OR g.id IN (SELECT sp.group_id FROM student_profiles sp WHERE sp.department_id=(SELECT department_id FROM teacher_profiles WHERE user_id=?)))`, [groupId, req.auth.userId, req.auth.userId]);
      if (!ok.length) fail(403, 'Нет доступа к чату этой группы');
    }
    const chatId = await tx(async (c) => {
      const id = await syncGroupChat(c, groupId, req.auth.userId);
      await c.execute('INSERT IGNORE INTO chat_members(chat_id,user_id) VALUES(?,?)', [id, req.auth.userId]);
      return id;
    });
    return res.json({ id: chatId, existing: true });
  }
  if (memberIds.length !== 1) fail(400, 'Выберите собеседника для личного чата');
  const targetId = Number(memberIds[0]);
  if (!Number.isInteger(targetId) || targetId === req.auth.userId) fail(400, 'Некорректный собеседник');
  if (!(await canMessage(req.auth, targetId))) fail(403, 'Можно писать только доступным учебным контактам');
  const [ex] = await pool.execute(`SELECT c.id FROM chats c JOIN chat_members a ON a.chat_id=c.id AND a.user_id=? JOIN chat_members b ON b.chat_id=c.id AND b.user_id=?
    WHERE c.chat_type='direct' AND (SELECT COUNT(*) FROM chat_members cm WHERE cm.chat_id=c.id)=2 LIMIT 1`, [req.auth.userId, targetId]);
  if (ex.length) return res.json({ id: ex[0].id, existing: true });
  const id = await tx(async (c) => {
    const [r] = await c.execute("INSERT INTO chats(chat_type,title,created_by) VALUES('direct',NULL,?)", [req.auth.userId]);
    await c.execute('INSERT INTO chat_members(chat_id,user_id) VALUES(?,?),(?,?)', [r.insertId, req.auth.userId, r.insertId, targetId]);
    return r.insertId;
  });
  res.status(201).json({ id });
}));

router.get('/chats/:id/members', asyncRoute(async (req, res) => {
  await requireMember(req, req.params.id);
  const [rows] = await pool.execute(`SELECT u.id,u.full_name AS fullName,u.role,g.name AS groupName FROM chat_members cm JOIN users u ON u.id=cm.user_id
    LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN study_groups g ON g.id=sp.group_id WHERE cm.chat_id=? ORDER BY FIELD(u.role,'teacher','admin','student'),u.full_name`, [req.params.id]);
  res.json({ members: rows });
}));

router.get('/chats/:id/messages', asyncRoute(async (req, res) => {
  await requireMember(req, req.params.id);
  const [rows] = await pool.execute(`SELECT * FROM (SELECT m.id,IF(m.deleted_at IS NULL,m.body,'') AS body,m.sent_at AS sentAt,m.edited_at AS editedAt,m.deleted_at IS NOT NULL AS deleted,
    m.sender_id AS senderId,u.full_name AS senderName FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.chat_id=? ORDER BY m.id DESC LIMIT 300) x ORDER BY id ASC`, [req.params.id]);
  const ids = rows.map((r) => r.id);
  let attachments = [];
  if (ids.length) [attachments] = await pool.query('SELECT id,message_id AS messageId,original_name AS originalName,size_bytes AS sizeBytes FROM message_attachments WHERE message_id IN (?)', [ids]);
  await pool.execute(`INSERT IGNORE INTO message_reads(message_id,user_id) SELECT m.id,? FROM messages m WHERE m.chat_id=? AND m.sender_id<>?`, [req.auth.userId, req.params.id, req.auth.userId]);
  res.json({ messages: rows.map((m) => ({ ...m, deleted: Boolean(m.deleted), attachments: attachments.filter((a) => a.messageId === m.id).map((a) => ({ ...a, url: `/api/message-attachments/${a.id}` })) })) });
}));

router.post('/chats/:id/messages', asyncRoute(async (req, res) => {
  const chat = await requireMember(req, req.params.id);
  const body = str(req.body?.body, 5001);
  if (body.length > 5000) fail(400, 'Сообщение не должно превышать 5000 символов');
  let file = null;
  if (req.body?.attachment) { try { file = validateUpload(req.body.attachment); } catch (e) { fail(400, e.message); } }
  if (!body && !file) fail(400, 'Введите сообщение или прикрепите файл');
  let stored = null;
  try {
    const id = await tx(async (c) => {
      const [r] = await c.execute('INSERT INTO messages(chat_id,sender_id,body) VALUES(?,?,?)', [req.params.id, req.auth.userId, body]);
      if (file) {
        stored = `chat-${randomUUID()}.${file.ext}`;
        await fs.promises.writeFile(path.join(uploadDir, stored), file.buffer);
        await c.execute('INSERT INTO message_attachments(message_id,original_name,storage_name,mime_type,size_bytes) VALUES(?,?,?,?,?)', [r.insertId, file.name, stored, file.mime, file.buffer.length]);
      }
      await c.execute('INSERT IGNORE INTO message_reads(message_id,user_id) VALUES(?,?)', [r.insertId, req.auth.userId]);
      if (chat.chat_type === 'direct') {
        const [rec] = await c.execute('SELECT user_id FROM chat_members WHERE chat_id=? AND user_id<>?', [req.params.id, req.auth.userId]);
        for (const x of rec) await notify(c, x.user_id, 'message', 'Новое личное сообщение', body || 'Вложение', `/chats/${req.params.id}`);
      }
      return r.insertId;
    });
    res.status(201).json({ id });
  } catch (e) {
    if (stored) fs.rm(path.join(uploadDir, stored), { force: true }, () => {});
    throw e;
  }
}));

async function ownMessage(req) {
  await requireMember(req, req.params.id);
  const [m] = await pool.execute('SELECT id,sender_id,deleted_at FROM messages WHERE id=? AND chat_id=?', [req.params.messageId, req.params.id]);
  if (!m.length) fail(404, 'Сообщение не найдено');
  if (m[0].deleted_at) fail(409, 'Сообщение уже удалено');
  return m[0];
}

router.patch('/chats/:id/messages/:messageId', asyncRoute(async (req, res) => {
  const m = await ownMessage(req);
  if (Number(m.sender_id) !== req.auth.userId) fail(403, 'Редактировать можно только свои сообщения');
  const body = str(req.body?.body, 5001);
  if (!body || body.length > 5000) fail(400, 'Сообщение должно содержать от 1 до 5000 символов');
  await pool.execute('UPDATE messages SET body=?,edited_at=NOW() WHERE id=?', [body, m.id]);
  res.json({ message: 'Сообщение изменено' });
}));

router.delete('/chats/:id/messages/:messageId', asyncRoute(async (req, res) => {
  const m = await ownMessage(req);
  if (Number(m.sender_id) !== req.auth.userId && req.auth.role !== 'admin') fail(403, 'Удалять можно только свои сообщения');
  const [files] = await pool.execute('SELECT storage_name FROM message_attachments WHERE message_id=?', [m.id]);
  await pool.execute("UPDATE messages SET body='',deleted_at=NOW() WHERE id=?", [m.id]);
  await pool.execute('DELETE FROM message_attachments WHERE message_id=?', [m.id]);
  for (const f of files) fs.rm(path.join(uploadDir, path.basename(f.storage_name)), { force: true }, () => {});
  res.json({ message: 'Сообщение удалено' });
}));

router.get('/message-attachments/:id', asyncRoute(async (req, res) => {
  const [a] = await pool.execute('SELECT ma.original_name,ma.storage_name,m.chat_id FROM message_attachments ma JOIN messages m ON m.id=ma.message_id WHERE ma.id=?', [req.params.id]);
  if (!a.length) fail(404, 'Файл не найден');
  await requireMember(req, a[0].chat_id);
  await sendStored(res, a[0].storage_name, a[0].original_name);
}));

export default router;
