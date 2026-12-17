import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { pool, tx } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { asyncRoute, fail, intOrNull, str, toSqlDateTime, notify, notifyMany } from '../lib/core.js';
import { validateUpload, mimeForName } from '../lib/files.js';
import { uploadDir } from '../paths.js';

const router = Router();
router.use(requireAuth);

const MAX_FILES = 5;

router.get('/homework', asyncRoute(async (req, res) => {
  const where = [], params = [req.auth.userId];
  if (req.auth.role === 'student') { where.push('ta.group_id=(SELECT group_id FROM student_profiles WHERE user_id=?)'); params.push(req.auth.userId); }
  if (req.auth.role === 'teacher') { where.push('ta.teacher_id=?'); params.push(req.auth.userId); }
  const [rows] = await pool.execute(`SELECT h.id,h.title,h.description,h.published_at AS publishedAt,h.deadline_at AS deadlineAt,
    ta.id AS assignmentId,ta.subject_id AS subjectId,s.name AS subjectName,ta.group_id AS groupId,g.name AS groupName,ta.teacher_id AS teacherId,u.full_name AS teacherName,
    sub.id AS submissionId,sub.status AS submissionStatus,sub.submitted_at AS submittedAt,sub.is_late AS isLate,sub.attempt_number AS attemptNumber,
    sub.resubmission_allowed AS resubmissionAllowed,gr.grade_value AS gradeValue,gr.comment AS gradeComment,
    (SELECT COUNT(*) FROM submissions x WHERE x.homework_id=h.id) AS submissionsCount,
    (SELECT COUNT(*) FROM student_profiles sp JOIN users su ON su.id=sp.user_id WHERE sp.group_id=ta.group_id AND su.status='active') AS studentsCount
    FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id JOIN subjects s ON s.id=ta.subject_id
    JOIN study_groups g ON g.id=ta.group_id JOIN users u ON u.id=ta.teacher_id
    LEFT JOIN submissions sub ON sub.homework_id=h.id AND sub.student_id=? LEFT JOIN grades gr ON gr.submission_id=sub.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.deadline_at`, params);
  res.json({ homework: rows });
}));

async function homeworkPayload(req) {
  const b = req.body || {};
  const title = str(b.title, 200), deadline = toSqlDateTime(b.deadlineAt);
  if (!title) fail(400, 'Укажите название задания');
  if (!deadline) fail(400, 'Укажите корректный срок сдачи');
  return { title, description: str(b.description, 10000) || null, deadline };
}
async function ownAssignment(req, assignmentId) {
  const [a] = await pool.execute('SELECT id,teacher_id,group_id FROM teaching_assignments WHERE id=?', [assignmentId]);
  if (!a.length) fail(404, 'Назначение не найдено');
  if (req.auth.role === 'teacher' && Number(a[0].teacher_id) !== req.auth.userId) fail(403, 'Можно работать только со своими дисциплинами');
  return a[0];
}
const groupStudents = async (groupId) => (await pool.execute("SELECT sp.user_id FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE sp.group_id=? AND u.status='active'", [groupId]))[0].map((x) => x.user_id);

router.post('/homework', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const assignmentId = intOrNull(req.body?.assignmentId);
  if (!assignmentId) fail(400, 'Выберите дисциплину и группу');
  const a = await ownAssignment(req, assignmentId);
  const p = await homeworkPayload(req);
  const [r] = await pool.execute('INSERT INTO homework(assignment_id,title,description,deadline_at,created_by) VALUES(?,?,?,?,?)', [assignmentId, p.title, p.description, p.deadline, req.auth.userId]);
  await notifyMany(null, await groupStudents(a.group_id), 'homework', 'Новое домашнее задание', p.title, '/homework');
  res.status(201).json({ id: r.insertId });
}));

async function ownHomework(req) {
  const [h] = await pool.execute('SELECT h.id,h.title,ta.teacher_id,ta.group_id FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE h.id=?', [req.params.id]);
  if (!h.length) fail(404, 'Задание не найдено');
  if (req.auth.role === 'teacher' && Number(h[0].teacher_id) !== req.auth.userId) fail(403, 'Нет доступа');
  return h[0];
}

router.put('/homework/:id', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const h = await ownHomework(req);
  const p = await homeworkPayload(req);
  await pool.execute('UPDATE homework SET title=?,description=?,deadline_at=? WHERE id=?', [p.title, p.description, p.deadline, h.id]);
  await notifyMany(null, await groupStudents(h.group_id), 'homework', 'Задание изменено', p.title, '/homework');
  res.json({ message: 'Задание обновлено' });
}));

router.delete('/homework/:id', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const h = await ownHomework(req);
  const [[{ n }]] = await pool.execute('SELECT COUNT(*) n FROM submissions WHERE homework_id=?', [h.id]);
  if (n) fail(409, `Удалить задание нельзя: по нему уже сдано работ — ${n}. ${req.auth.role === 'admin' ? 'Администратор может удалить задание вместе с работами из раздела «Администрирование».' : 'Обратитесь к администратору.'}`);
  await pool.execute('DELETE FROM homework WHERE id=?', [h.id]);
  res.json({ message: 'Задание удалено' });
}));

router.post('/homework/:id/submit', requireRole('student'), asyncRoute(async (req, res) => {
  const [h] = await pool.execute('SELECT h.id,h.title,h.deadline_at,ta.group_id,ta.teacher_id FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE h.id=?', [req.params.id]);
  if (!h.length) fail(404, 'Задание не найдено');
  const [sp] = await pool.execute('SELECT group_id FROM student_profiles WHERE user_id=?', [req.auth.userId]);
  if (!sp.length || Number(sp[0].group_id) !== Number(h[0].group_id)) fail(403, 'Задание не предназначено вашей группе');

  const incoming = [...(Array.isArray(req.body?.attachments) ? req.body.attachments : []), ...(req.body?.attachment ? [req.body.attachment] : [])];
  if (incoming.length > MAX_FILES) fail(400, `Можно прикрепить не более ${MAX_FILES} файлов`);
  let files;
  try { files = incoming.map(validateUpload); } catch (e) { fail(400, e.message); }
  const note = str(req.body?.note, 500);
  if (!note && !files.length) fail(400, 'Добавьте комментарий или прикрепите файл');

  const [old] = await pool.execute('SELECT id,status,resubmission_allowed FROM submissions WHERE homework_id=? AND student_id=?', [req.params.id, req.auth.userId]);
  if (old.length && old[0].status === 'checked' && !old[0].resubmission_allowed) fail(409, 'Работа уже проверена. Повторная сдача возможна только после разрешения преподавателя.');

  const written = [];
  try {
    const result = await tx(async (c) => {
      let id, attempt;
      if (old.length) {
        id = old[0].id;
        await c.execute("UPDATE submissions SET status='submitted',submitted_at=NOW(),is_late=(NOW()>?),resubmission_allowed=0,attempt_number=attempt_number+1 WHERE id=?", [h[0].deadline_at, id]);
      } else {
        const [r] = await c.execute("INSERT INTO submissions(homework_id,student_id,status,submitted_at,is_late,attempt_number) VALUES(?,?,'submitted',NOW(),NOW()>?,1)", [req.params.id, req.auth.userId, h[0].deadline_at]);
        id = r.insertId;
      }
      [[{ attempt }]] = await c.execute('SELECT attempt_number AS attempt FROM submissions WHERE id=?', [id]);
      await c.execute('INSERT INTO submission_attempts(submission_id,attempt_number,submitted_at,note) VALUES(?,?,NOW(),?)', [id, attempt, note || null]);
      for (const f of files) {
        const storageName = `${randomUUID()}.${f.ext}`;
        await fs.promises.writeFile(path.join(uploadDir, storageName), f.buffer);
        written.push(storageName);
        await c.execute('INSERT INTO submission_files(submission_id,original_name,storage_name,mime_type,size_bytes,attempt_number) VALUES(?,?,?,?,?,?)', [id, f.name, storageName, f.mime, f.buffer.length, attempt]);
      }
      await notify(c, h[0].teacher_id, 'submission', 'Работа отправлена на проверку', `${h[0].title} — сдача №${attempt}`, '/grades');
      return { id, attempt };
    });
    res.status(201).json({ ...result, message: 'Работа отправлена на проверку', files: files.length });
  } catch (e) {
    for (const n of written) fs.rm(path.join(uploadDir, n), { force: true }, () => {});
    throw e;
  }
}));

async function submissionAccess(req, id) {
  const [rows] = await pool.execute(`SELECT sub.id,sub.student_id,sub.homework_id,sub.status,h.title,ta.teacher_id
    FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sub.id=?`, [id]);
  if (!rows.length) fail(404, 'Работа не найдена');
  const s = rows[0];
  const ok = req.auth.role === 'admin' || Number(s.student_id) === req.auth.userId || (req.auth.role === 'teacher' && Number(s.teacher_id) === req.auth.userId);
  if (!ok) fail(403, 'Нет доступа');
  return s;
}

router.get('/submissions', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const params = [], where = [];
  if (req.auth.role === 'teacher') { where.push('ta.teacher_id=?'); params.push(req.auth.userId); }
  if (intOrNull(req.query.homeworkId)) { where.push('sub.homework_id=?'); params.push(intOrNull(req.query.homeworkId)); }
  const [rows] = await pool.execute(`SELECT sub.id,sub.status,sub.submitted_at AS submittedAt,sub.is_late AS isLate,sub.attempt_number AS attemptNumber,sub.resubmission_allowed AS resubmissionAllowed,
    u.full_name AS studentName,u.id AS studentId,h.id AS homeworkId,h.title AS homeworkTitle,s.name AS subjectName,g.name AS groupName,
    gr.grade_value AS gradeValue,gr.comment,
    (SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id=sub.id) AS fileCount
    FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id JOIN subjects s ON s.id=ta.subject_id
    JOIN study_groups g ON g.id=ta.group_id JOIN users u ON u.id=sub.student_id LEFT JOIN grades gr ON gr.submission_id=sub.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sub.submitted_at DESC LIMIT 500`, params);
  res.json({ submissions: rows });
}));

router.get('/submissions/:id/attempts', asyncRoute(async (req, res) => {
  const s = await submissionAccess(req, req.params.id);
  const [attempts] = await pool.execute('SELECT attempt_number AS attemptNumber,submitted_at AS submittedAt,note FROM submission_attempts WHERE submission_id=? ORDER BY attempt_number', [s.id]);
  const [files] = await pool.execute('SELECT id,original_name AS originalName,size_bytes AS sizeBytes,attempt_number AS attemptNumber FROM submission_files WHERE submission_id=? ORDER BY id', [s.id]);
  res.json({ attempts: attempts.map((a) => ({ ...a, files: files.filter((f) => Number(f.attemptNumber) === Number(a.attemptNumber)).map((f) => ({ ...f, url: `/api/submission-files/${f.id}` })) })) });
}));

router.get('/submissions/:id/files', asyncRoute(async (req, res) => {
  const s = await submissionAccess(req, req.params.id);
  const [files] = await pool.execute('SELECT id,original_name AS originalName,mime_type AS mimeType,size_bytes AS sizeBytes,attempt_number AS attemptNumber FROM submission_files WHERE submission_id=? ORDER BY id', [s.id]);
  res.json({ files: files.map((f) => ({ ...f, url: `/api/submission-files/${f.id}` })) });
}));

router.get('/submission-files/:id', asyncRoute(async (req, res) => {
  const [rows] = await pool.execute('SELECT original_name,storage_name,submission_id FROM submission_files WHERE id=?', [req.params.id]);
  if (!rows.length) fail(404, 'Файл не найден');
  await submissionAccess(req, rows[0].submission_id);
  await sendStored(res, rows[0].storage_name, rows[0].original_name);
}));

export async function sendStored(res, storageName, originalName) {
  const full = path.join(uploadDir, path.basename(storageName));
  try { await fs.promises.access(full); } catch { fail(404, 'Файл отсутствует на сервере'); }
  res.setHeader('Content-Type', mimeForName(originalName));
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(originalName)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(full).pipe(res);
}

router.post('/submissions/:id/allow-resubmit', requireRole('admin', 'teacher'), asyncRoute(async (req, res) => {
  const s = await submissionAccess(req, req.params.id);
  await pool.execute('UPDATE submissions SET resubmission_allowed=1 WHERE id=?', [s.id]);
  await notify(null, s.student_id, 'submission', 'Разрешена повторная сдача', s.title, '/homework');
  res.json({ message: 'Студенту разрешена повторная сдача' });
}));

export default router;
