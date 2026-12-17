import { Router } from 'express';
import { pool, tx } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { asyncRoute, fail, intOrNull, str, isDate, notify, GRADE_VALUES, weekTypeForDate } from '../lib/core.js';

const router = Router();
router.use(requireAuth);

const gradeLabel = (v) => ({ pass: 'зачёт', fail: 'незачёт' }[v] || v);

router.get('/grades', asyncRoute(async (req, res) => {
  const where = ['1=1'], params = [];
  if (req.auth.role === 'student') { where.push('studentId=?'); params.push(req.auth.userId); }
  if (req.auth.role === 'teacher') { where.push('teacherId=?'); params.push(req.auth.userId); }
  if (intOrNull(req.query.subjectId)) { where.push('subjectId=?'); params.push(intOrNull(req.query.subjectId)); }
  const [rows] = await pool.execute(`SELECT * FROM (
    SELECT CONCAT('h',gr.id) AS id,'homework' AS source,sub.id AS refId,CAST(gr.grade_value AS CHAR) AS gradeValue,gr.comment,gr.graded_at AS gradedAt,
      h.title AS title,DATE(COALESCE(sub.submitted_at,gr.graded_at)) AS lessonDate,ta.id AS assignmentId,ta.subject_id AS subjectId,s.name AS subjectName,
      sub.student_id AS studentId,u.full_name AS studentName,g.name AS groupName,ta.teacher_id AS teacherId,tu.full_name AS teacherName
    FROM grades gr JOIN submissions sub ON sub.id=gr.submission_id JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id
      JOIN subjects s ON s.id=ta.subject_id JOIN users u ON u.id=sub.student_id JOIN study_groups g ON g.id=ta.group_id JOIN users tu ON tu.id=ta.teacher_id
    UNION ALL
    SELECT CONCAT('j',j.id),'journal',j.id,CAST(j.grade_value AS CHAR),j.comment,j.graded_at,'Занятие',j.lesson_date,ta.id,ta.subject_id,s.name,
      j.student_id,u.full_name,g.name,ta.teacher_id,tu.full_name
    FROM journal_grades j JOIN teaching_assignments ta ON ta.id=j.assignment_id JOIN subjects s ON s.id=ta.subject_id JOIN users u ON u.id=j.student_id
      JOIN study_groups g ON g.id=ta.group_id JOIN users tu ON tu.id=ta.teacher_id
  ) x WHERE ${where.join(' AND ')} ORDER BY lessonDate DESC,gradedAt DESC LIMIT 1000`, params);
  res.json({ grades: rows });
}));

async function logHistory(c, source, refId, studentId, oldValue, newValue, comment, userId) {
  await c.execute('INSERT INTO grade_history(source,ref_id,student_id,old_value,new_value,comment,changed_by) VALUES(?,?,?,?,?,?,?)', [source, refId, studentId, oldValue, newValue, comment || null, userId]);
}

router.post('/submissions/:id/grade', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const gradeValue = String(req.body?.gradeValue ?? ''), comment = str(req.body?.comment, 2000);
  if (!GRADE_VALUES.includes(gradeValue)) fail(400, 'Недопустимая оценка');
  const [r] = await pool.execute('SELECT sub.id,sub.student_id,h.title,ta.teacher_id FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sub.id=?', [req.params.id]);
  if (!r.length) fail(404, 'Работа не найдена');
  if (req.auth.role === 'teacher' && Number(r[0].teacher_id) !== req.auth.userId) fail(403, 'Нет доступа: можно оценивать только работы по своим дисциплинам');
  await tx(async (c) => {
    const [old] = await c.execute('SELECT id,grade_value FROM grades WHERE submission_id=? FOR UPDATE', [req.params.id]);
    await c.execute('INSERT INTO grades(submission_id,grade_value,comment,graded_by) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE grade_value=VALUES(grade_value),comment=VALUES(comment),graded_by=VALUES(graded_by),graded_at=NOW()', [req.params.id, gradeValue, comment || null, req.auth.userId]);
    await c.execute("UPDATE submissions SET status='checked' WHERE id=?", [req.params.id]);
    await logHistory(c, 'homework', Number(req.params.id), r[0].student_id, old[0]?.grade_value ?? null, gradeValue, comment, req.auth.userId);
    await notify(c, r[0].student_id, 'grade', old.length ? 'Оценка изменена' : 'Работа проверена', `Оценка: ${gradeLabel(gradeValue)} — ${r[0].title}${comment ? `. Комментарий: ${comment}` : ''}`, '/grades');
  });
  res.json({ message: 'Оценка сохранена' });
}));

/* ---------- Журнал оценок по календарю ---------- */
async function journalAssignment(req, assignmentId) {
  const [a] = await pool.execute(`SELECT ta.id,ta.teacher_id,ta.subject_id,ta.group_id,s.name AS subjectName,g.name AS groupName
    FROM teaching_assignments ta JOIN subjects s ON s.id=ta.subject_id JOIN study_groups g ON g.id=ta.group_id WHERE ta.id=?`, [assignmentId]);
  if (!a.length) fail(404, 'Назначение не найдено');
  if (req.auth.role === 'teacher' && Number(a[0].teacher_id) !== req.auth.userId) fail(403, 'Нет доступа к чужой дисциплине');
  return a[0];
}

router.get('/journal', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const a = await journalAssignment(req, intOrNull(req.query.assignmentId));
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const from = `${month}-01`, last = new Date(Date.UTC(y, m, 0)).getUTCDate(), to = `${month}-${String(last).padStart(2, '0')}`;
  const [students] = await pool.execute("SELECT u.id,u.full_name AS fullName FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE sp.group_id=? AND u.status='active' ORDER BY u.full_name", [a.group_id]);
  const [grades] = await pool.execute('SELECT id,student_id AS studentId,lesson_date AS lessonDate,grade_value AS gradeValue,comment FROM journal_grades WHERE assignment_id=? AND lesson_date BETWEEN ? AND ?', [a.id, from, to]);
  const [hw] = await pool.execute(`SELECT sub.student_id AS studentId,DATE(gr.graded_at) AS lessonDate,gr.grade_value AS gradeValue,h.title
    FROM grades gr JOIN submissions sub ON sub.id=gr.submission_id JOIN homework h ON h.id=sub.homework_id WHERE h.assignment_id=? AND DATE(gr.graded_at) BETWEEN ? AND ?`, [a.id, from, to]);
  const [entries] = await pool.execute(`SELECT weekday,week_type AS weekType,TIME_FORMAT(starts_at,'%H:%i') AS startsAt,TIME_FORMAT(ends_at,'%H:%i') AS endsAt,lesson_type AS lessonType,valid_from AS validFrom,valid_until AS validUntil
    FROM schedule_entries WHERE teacher_id=? AND subject_id=? AND group_id=?`, [a.teacher_id, a.subject_id, a.group_id]);
  const lessons = [];
  for (let day = 1; day <= last; day++) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const wd = ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1, wt = weekTypeForDate(date);
    for (const e of entries) {
      if (Number(e.weekday) === wd && (e.weekType === 'both' || e.weekType === wt) && (!e.validFrom || e.validFrom <= date) && (!e.validUntil || e.validUntil >= date)) lessons.push({ date, startsAt: e.startsAt, endsAt: e.endsAt, lessonType: e.lessonType });
    }
  }
  res.json({ assignment: { id: a.id, subjectName: a.subjectName, groupName: a.groupName }, month, students, grades, homeworkGrades: hw, lessons });
}));

router.post('/journal', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const b = req.body || {};
  const a = await journalAssignment(req, intOrNull(b.assignmentId));
  const studentId = intOrNull(b.studentId), date = String(b.lessonDate || '');
  if (!isDate(date)) fail(400, 'Укажите корректную дату занятия');
  if (date > new Date().toISOString().slice(0, 10)) fail(400, 'Нельзя выставить оценку на будущую дату');
  const [st] = await pool.execute("SELECT u.id FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=? AND sp.group_id=? AND u.status='active'", [studentId, a.group_id]);
  if (!st.length) fail(400, 'Студент не относится к группе этой дисциплины');
  const value = b.gradeValue === null || b.gradeValue === '' || b.gradeValue === undefined ? null : String(b.gradeValue);
  if (value !== null && !GRADE_VALUES.includes(value)) fail(400, 'Недопустимая оценка');
  const comment = str(b.comment, 2000);
  await tx(async (c) => {
    const [old] = await c.execute('SELECT id,grade_value FROM journal_grades WHERE assignment_id=? AND student_id=? AND lesson_date=? FOR UPDATE', [a.id, studentId, date]);
    if (value === null) {
      if (!old.length) return;
      await c.execute('DELETE FROM journal_grades WHERE id=?', [old[0].id]);
      await logHistory(c, 'journal', old[0].id, studentId, old[0].grade_value, null, 'Оценка удалена', req.auth.userId);
      return;
    }
    let id = old[0]?.id;
    if (old.length) await c.execute('UPDATE journal_grades SET grade_value=?,comment=?,graded_by=?,graded_at=NOW() WHERE id=?', [value, comment || null, req.auth.userId, id]);
    else [{ insertId: id }] = await c.execute('INSERT INTO journal_grades(assignment_id,student_id,lesson_date,grade_value,comment,graded_by) VALUES(?,?,?,?,?,?)', [a.id, studentId, date, value, comment || null, req.auth.userId]);
    await logHistory(c, 'journal', id, studentId, old[0]?.grade_value ?? null, value, comment, req.auth.userId);
    await notify(c, studentId, 'grade', old.length ? 'Оценка изменена' : 'Выставлена оценка', `${a.subjectName}, ${date}: ${gradeLabel(value)}${comment ? `. ${comment}` : ''}`, '/grades');
  });
  res.json({ message: value === null ? 'Оценка удалена' : 'Оценка сохранена' });
}));

router.get('/grade-history', asyncRoute(async (req, res) => {
  const source = req.query.source, refId = intOrNull(req.query.refId);
  if (!['homework', 'journal'].includes(source) || !refId) fail(400, 'Некорректный запрос истории');
  let owner;
  if (source === 'homework') [owner] = await pool.execute('SELECT sub.student_id,ta.teacher_id FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sub.id=?', [refId]);
  else [owner] = await pool.execute('SELECT j.student_id,ta.teacher_id FROM journal_grades j JOIN teaching_assignments ta ON ta.id=j.assignment_id WHERE j.id=?', [refId]);
  if (!owner.length) {
    const [h] = await pool.execute('SELECT student_id FROM grade_history WHERE source=? AND ref_id=? LIMIT 1', [source, refId]);
    if (!h.length || (req.auth.role !== 'admin' && Number(h[0].student_id) !== req.auth.userId)) fail(404, 'История не найдена');
  } else {
    const o = owner[0];
    if (req.auth.role === 'student' && Number(o.student_id) !== req.auth.userId) fail(403, 'Нет доступа');
    if (req.auth.role === 'teacher' && Number(o.teacher_id) !== req.auth.userId) fail(403, 'Нет доступа');
  }
  const [rows] = await pool.execute(`SELECT h.id,h.old_value AS oldValue,h.new_value AS newValue,h.comment,h.changed_at AS changedAt,u.full_name AS changedBy
    FROM grade_history h LEFT JOIN users u ON u.id=h.changed_by WHERE h.source=? AND h.ref_id=? ORDER BY h.id DESC`, [source, refId]);
  res.json({ history: rows });
}));

export default router;
