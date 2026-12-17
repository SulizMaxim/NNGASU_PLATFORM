import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { asyncRoute, fail, intOrNull, str, isDate, isTime, notifyMany, audit } from '../lib/core.js';

const router = Router();
router.use(requireAuth);

const LESSON_TYPES = ['lecture', 'practice', 'lab'];
const WEEK_TYPES = ['both', 'odd', 'even'];
const hhmm = (t) => String(t).slice(0, 5);

const SELECT = `SELECT se.id,se.weekday,se.week_type AS weekType,TIME_FORMAT(se.starts_at,'%H:%i') AS startsAt,TIME_FORMAT(se.ends_at,'%H:%i') AS endsAt,
  se.room,se.lesson_type AS lessonType,se.valid_from AS validFrom,se.valid_until AS validUntil,se.group_id AS groupId,g.name AS groupName,
  se.subject_id AS subjectId,s.name AS subjectName,se.teacher_id AS teacherId,u.full_name AS teacherName
  FROM schedule_entries se JOIN subjects s ON s.id=se.subject_id JOIN users u ON u.id=se.teacher_id JOIN study_groups g ON g.id=se.group_id`;

router.get('/schedule', asyncRoute(async (req, res) => {
  const where = [], params = [];
  const groupId = intOrNull(req.query.groupId);
  if (req.auth.role === 'student') {
    let gid = groupId;
    if (!gid) {
      const [p] = await pool.execute('SELECT group_id FROM student_profiles WHERE user_id=?', [req.auth.userId]);
      gid = p[0]?.group_id;
    }
    if (!gid) return res.json({ schedule: [], groupId: null });
    where.push('se.group_id=?'); params.push(gid);
  } else {
    if (req.auth.role === 'teacher') { where.push('se.teacher_id=?'); params.push(req.auth.userId); }
    if (groupId) { where.push('se.group_id=?'); params.push(groupId); }
  }
  const [rows] = await pool.execute(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY se.weekday,se.starts_at`, params);
  res.json({ schedule: rows });
}));

async function parseLesson(req, b) {
  const subjectId = intOrNull(b.subjectId), groupId = intOrNull(b.groupId), weekday = Number(b.weekday);
  if (!subjectId || !groupId) fail(400, 'Выберите дисциплину и группу');
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) fail(400, 'Некорректный день недели');
  if (!isTime(b.startsAt) || !isTime(b.endsAt)) fail(400, 'Укажите время начала и окончания в формате ЧЧ:ММ');
  const startsAt = hhmm(b.startsAt), endsAt = hhmm(b.endsAt);
  if (endsAt <= startsAt) fail(400, 'Время окончания должно быть позже начала');
  const weekType = WEEK_TYPES.includes(b.weekType) ? b.weekType : 'both';
  const lessonType = LESSON_TYPES.includes(b.lessonType) ? b.lessonType : 'lecture';
  const validFrom = b.validFrom ? String(b.validFrom) : null, validUntil = b.validUntil ? String(b.validUntil) : null;
  if ((validFrom && !isDate(validFrom)) || (validUntil && !isDate(validUntil))) fail(400, 'Некорректный период действия занятия');
  if (validFrom && validUntil && validFrom > validUntil) fail(400, 'Дата начала действия позже даты окончания');
  const teacherId = req.auth.role === 'teacher' ? req.auth.userId : intOrNull(b.teacherId);
  if (!teacherId) fail(400, 'Выберите преподавателя');
  const [a] = await pool.execute('SELECT id FROM teaching_assignments WHERE teacher_id=? AND subject_id=? AND group_id=? LIMIT 1', [teacherId, subjectId, groupId]);
  if (!a.length) fail(req.auth.role === 'teacher' ? 403 : 400, 'У преподавателя нет назначения на эту дисциплину и группу. Сначала создайте назначение в разделе «Администрирование».');
  return { subjectId, groupId, teacherId, weekday, weekType, startsAt, endsAt, room: str(b.room, 80) || null, lessonType, validFrom, validUntil };
}

async function findConflict(l, excludeId = 0) {
  const [rows] = await pool.execute(`SELECT se.group_id,se.teacher_id,se.room,s.name AS subjectName,g.name AS groupName,u.full_name AS teacherName
    FROM schedule_entries se JOIN subjects s ON s.id=se.subject_id JOIN study_groups g ON g.id=se.group_id JOIN users u ON u.id=se.teacher_id
    WHERE se.id<>? AND se.weekday=? AND se.starts_at<? AND se.ends_at>? AND (se.week_type='both' OR ?='both' OR se.week_type=?)
    AND (se.valid_from IS NULL OR ? IS NULL OR se.valid_from<=?) AND (se.valid_until IS NULL OR ? IS NULL OR se.valid_until>=?)
    AND (se.group_id=? OR se.teacher_id=? OR (? IS NOT NULL AND se.room=?))`,
  [excludeId, l.weekday, l.endsAt, l.startsAt, l.weekType, l.weekType, l.validUntil, l.validUntil, l.validFrom, l.validFrom, l.groupId, l.teacherId, l.room, l.room]);
  const c = rows[0];
  if (!c) return null;
  if (Number(c.group_id) === l.groupId) return `Конфликт: у группы ${c.groupName} в это время уже есть занятие «${c.subjectName}».`;
  if (Number(c.teacher_id) === l.teacherId) return `Конфликт: преподаватель ${c.teacherName} в это время ведёт «${c.subjectName}» у группы ${c.groupName}.`;
  return `Конфликт: аудитория ${c.room} в это время занята (${c.groupName}, «${c.subjectName}»).`;
}

async function notifyChange(req, groupId, teacherId, title, subjectId) {
  const [s] = await pool.execute('SELECT name FROM subjects WHERE id=?', [subjectId]);
  const [stu] = await pool.execute("SELECT user_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.group_id=? AND u.status='active'", [groupId]);
  const ids = stu.map((x) => x.user_id);
  if (req.auth.userId !== teacherId) ids.push(teacherId);
  await notifyMany(null, ids, 'schedule', title, `Дисциплина: ${s[0]?.name || 'занятие'}`, '/schedule');
}

router.post('/schedule', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const l = await parseLesson(req, req.body || {});
  const conflict = await findConflict(l);
  if (conflict) fail(409, conflict);
  const [r] = await pool.execute('INSERT INTO schedule_entries(subject_id,teacher_id,group_id,weekday,week_type,starts_at,ends_at,room,lesson_type,valid_from,valid_until) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [l.subjectId, l.teacherId, l.groupId, l.weekday, l.weekType, l.startsAt, l.endsAt, l.room, l.lessonType, l.validFrom, l.validUntil]);
  await notifyChange(req, l.groupId, l.teacherId, 'Добавлено занятие', l.subjectId);
  if (req.auth.role === 'admin') await audit(req, 'schedule.create', 'schedule_entry', r.insertId, l);
  res.status(201).json({ id: r.insertId });
}));

async function ownEntry(req) {
  const [rows] = await pool.execute('SELECT id,teacher_id,group_id,subject_id FROM schedule_entries WHERE id=?', [req.params.id]);
  if (!rows.length) fail(404, 'Занятие не найдено');
  if (req.auth.role === 'teacher' && Number(rows[0].teacher_id) !== req.auth.userId) fail(403, 'Нет доступа');
  return rows[0];
}

router.put('/schedule/:id', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const cur = await ownEntry(req);
  const l = await parseLesson(req, req.body || {});
  const conflict = await findConflict(l, Number(cur.id));
  if (conflict) fail(409, conflict);
  await pool.execute('UPDATE schedule_entries SET subject_id=?,teacher_id=?,group_id=?,weekday=?,week_type=?,starts_at=?,ends_at=?,room=?,lesson_type=?,valid_from=?,valid_until=? WHERE id=?',
    [l.subjectId, l.teacherId, l.groupId, l.weekday, l.weekType, l.startsAt, l.endsAt, l.room, l.lessonType, l.validFrom, l.validUntil, cur.id]);
  await notifyChange(req, l.groupId, l.teacherId, 'Занятие изменено', l.subjectId);
  if (req.auth.role === 'admin') await audit(req, 'schedule.update', 'schedule_entry', Number(cur.id), l);
  res.json({ message: 'Занятие обновлено' });
}));

router.delete('/schedule/:id', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const cur = await ownEntry(req);
  await pool.execute('DELETE FROM schedule_entries WHERE id=?', [cur.id]);
  await notifyChange(req, cur.group_id, Number(cur.teacher_id), 'Занятие отменено', cur.subject_id);
  if (req.auth.role === 'admin') await audit(req, 'schedule.delete', 'schedule_entry', Number(cur.id));
  res.json({ message: 'Удалено' });
}));

export default router;
