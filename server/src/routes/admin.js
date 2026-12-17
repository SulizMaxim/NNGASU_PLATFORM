import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { pool, tx } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { asyncRoute, fail, str, intOrNull, audit, notify } from '../lib/core.js';
import { resolvePlacement } from '../lib/placement.js';
import { syncUser, syncGroupChat, syncTeachersChat, syncAll } from '../lib/chats.js';
import { uploadDir } from '../paths.js';

const router = Router();
router.use('/admin', requireAuth, requireRole('admin'));

router.get('/admin/users', asyncRoute(async (_req, res) => {
  const [rows] = await pool.query(`SELECT u.id,u.full_name AS fullName,u.email,u.role,u.status,u.created_at AS createdAt,u.email_verified_at AS emailVerifiedAt,
    COALESCE(sp.faculty_id,tp.faculty_id) AS facultyId,COALESCE(sp.department_id,tp.department_id) AS departmentId,
    sp.direction_id AS directionId,sp.group_id AS groupId,g.name AS groupName,
    f.name AS facultyName,d.name AS departmentName
    FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN teacher_profiles tp ON tp.user_id=u.id
    LEFT JOIN study_groups g ON g.id=sp.group_id
    LEFT JOIN faculties f ON f.id=COALESCE(sp.faculty_id,tp.faculty_id) LEFT JOIN departments d ON d.id=COALESCE(sp.department_id,tp.department_id)
    ORDER BY u.created_at DESC`);
  res.json({ users: rows });
}));

router.patch('/admin/users/:id', asyncRoute(async (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  const [users] = await pool.execute('SELECT id,role FROM users WHERE id=?', [id]);
  if (!users.length) fail(404, 'Пользователь не найден');
  const { role } = users[0];
  const fullName = str(b.fullName, 160);
  if (!fullName) fail(400, 'Укажите ФИО');
  if (role === 'admin') {
    await pool.execute('UPDATE users SET full_name=? WHERE id=?', [fullName, id]);
  } else {
    const place = await resolvePlacement(b, role, { required: false });
    await tx(async (c) => {
      await c.execute('UPDATE users SET full_name=? WHERE id=?', [fullName, id]);
      if (role === 'student') {
        await c.execute(`INSERT INTO student_profiles(user_id,faculty_id,department_id,direction_id,group_id) VALUES(?,?,?,?,?)
          ON DUPLICATE KEY UPDATE faculty_id=VALUES(faculty_id),department_id=VALUES(department_id),direction_id=VALUES(direction_id),group_id=VALUES(group_id)`,
        [id, place.facultyId, place.departmentId, place.directionId, place.groupId]);
      } else {
        await c.execute(`INSERT INTO teacher_profiles(user_id,faculty_id,department_id) VALUES(?,?,?)
          ON DUPLICATE KEY UPDATE faculty_id=VALUES(faculty_id),department_id=VALUES(department_id)`, [id, place.facultyId, place.departmentId]);
      }
      await syncUser(c, { id, role }, req.auth.userId);
    });
  }
  await audit(req, 'user.update', 'user', id, { role, groupId: b.groupId || null });
  res.json({ message: 'Данные пользователя обновлены' });
}));

router.patch('/admin/users/:id/status', asyncRoute(async (req, res) => {
  const { status } = req.body || {};
  if (!['active', 'blocked'].includes(status)) fail(400, 'Статус должен быть active или blocked');
  if (Number(req.params.id) === req.auth.userId && status === 'blocked') fail(400, 'Нельзя заблокировать собственную учётную запись');
  const [u] = await pool.execute('SELECT id,role,status FROM users WHERE id=?', [req.params.id]);
  if (!u.length) fail(404, 'Пользователь не найден');
  if (['pending', 'rejected'].includes(u[0].status)) fail(409, 'Статус пользователя изменяется через рассмотрение заявки');
  await pool.execute('UPDATE users SET status=? WHERE id=?', [status, req.params.id]);
  await syncUser(null, { id: u[0].id, role: u[0].role }, req.auth.userId);
  if (u[0].role === 'teacher') await syncAll(req.auth.userId);
  await audit(req, status === 'blocked' ? 'user.block' : 'user.unblock', 'user', Number(req.params.id));
  res.json({ message: 'Статус обновлён' });
}));

router.get('/admin/registrations', asyncRoute(async (_req, res) => {
  const [rows] = await pool.query(`SELECT rr.id,rr.status,rr.created_at AS createdAt,rr.reason,u.id AS userId,u.full_name AS fullName,u.email,
    tp.faculty_id AS facultyId,tp.department_id AS departmentId,f.name AS facultyName,d.name AS departmentName
    FROM registration_requests rr JOIN users u ON u.id=rr.user_id LEFT JOIN teacher_profiles tp ON tp.user_id=u.id
    LEFT JOIN faculties f ON f.id=tp.faculty_id LEFT JOIN departments d ON d.id=tp.department_id ORDER BY rr.created_at DESC`);
  res.json({ registrations: rows });
}));

router.patch('/admin/registrations/:id', asyncRoute(async (req, res) => {
  const { status } = req.body || {};
  const reason = str(req.body?.reason, 500);
  if (!['approved', 'rejected'].includes(status)) fail(400, 'Статус должен быть approved или rejected.');
  await tx(async (c) => {
    const [rows] = await c.execute('SELECT user_id,status FROM registration_requests WHERE id=? FOR UPDATE', [req.params.id]);
    if (!rows.length) fail(404, 'Заявка не найдена.');
    if (rows[0].status !== 'pending') fail(409, 'Заявка уже обработана.');
    await c.execute('UPDATE registration_requests SET status=?,reason=?,reviewed_by=?,reviewed_at=NOW() WHERE id=?', [status, reason, req.auth.userId, req.params.id]);
    await c.execute('UPDATE users SET status=? WHERE id=?', [status === 'approved' ? 'active' : 'rejected', rows[0].user_id]);
    if (status === 'approved') await syncTeachersChat(c, req.auth.userId);
    await notify(c, rows[0].user_id, 'registration', status === 'approved' ? 'Заявка подтверждена' : 'Заявка отклонена', reason || null);
  });
  await audit(req, `registration.${status}`, 'registration_request', Number(req.params.id), { reason });
  res.json({ message: status === 'approved' ? 'Заявка подтверждена.' : 'Заявка отклонена.' });
}));

/* ---------- Учебная структура: создание, изменение, удаление ---------- */
const count = async (sql, p) => Number((await pool.execute(sql, p))[0][0].n);

const structure = {
  faculties: {
    label: 'Факультет',
    validate: async (b) => { if (!str(b.name)) fail(400, 'Укажите название факультета'); return [str(b.name, 180)]; },
    insert: 'INSERT INTO faculties(name) VALUES(?)',
    update: 'UPDATE faculties SET name=? WHERE id=?',
    deps: [['кафедр', 'SELECT COUNT(*) n FROM departments WHERE faculty_id=?'], ['направлений', 'SELECT COUNT(*) n FROM study_directions WHERE faculty_id=?'],
      ['студентов', 'SELECT COUNT(*) n FROM student_profiles WHERE faculty_id=?'], ['преподавателей', 'SELECT COUNT(*) n FROM teacher_profiles WHERE faculty_id=?']],
    table: 'faculties'
  },
  departments: {
    label: 'Кафедра',
    validate: async (b) => { if (!str(b.name) || !intOrNull(b.facultyId)) fail(400, 'Нужны факультет и название кафедры'); return [intOrNull(b.facultyId), str(b.name, 180)]; },
    insert: 'INSERT INTO departments(faculty_id,name) VALUES(?,?)',
    update: 'UPDATE departments SET faculty_id=?,name=? WHERE id=?',
    deps: [['дисциплин', 'SELECT COUNT(*) n FROM subjects WHERE department_id=?'], ['студентов', 'SELECT COUNT(*) n FROM student_profiles WHERE department_id=?'], ['преподавателей', 'SELECT COUNT(*) n FROM teacher_profiles WHERE department_id=?']],
    table: 'departments'
  },
  directions: {
    label: 'Направление',
    validate: async (b) => { if (!str(b.name) || !intOrNull(b.facultyId)) fail(400, 'Нужны факультет и название направления'); return [intOrNull(b.facultyId), str(b.code, 32) || null, str(b.name, 180)]; },
    insert: 'INSERT INTO study_directions(faculty_id,code,name) VALUES(?,?,?)',
    update: 'UPDATE study_directions SET faculty_id=?,code=?,name=? WHERE id=?',
    deps: [['групп', 'SELECT COUNT(*) n FROM study_groups WHERE direction_id=?'], ['студентов', 'SELECT COUNT(*) n FROM student_profiles WHERE direction_id=?']],
    table: 'study_directions'
  },
  groups: {
    label: 'Группа',
    validate: async (b) => {
      if (!str(b.name)) fail(400, 'Укажите название группы');
      const year = b.yearOfStudy === '' || b.yearOfStudy == null ? null : Number(b.yearOfStudy);
      if (year !== null && !(Number.isInteger(year) && year >= 1 && year <= 8)) fail(400, 'Курс должен быть числом от 1 до 8');
      return [intOrNull(b.directionId), str(b.name, 80), year];
    },
    insert: 'INSERT INTO study_groups(direction_id,name,year_of_study) VALUES(?,?,?)',
    update: 'UPDATE study_groups SET direction_id=?,name=?,year_of_study=? WHERE id=?',
    deps: [['студентов', 'SELECT COUNT(*) n FROM student_profiles WHERE group_id=?'], ['назначений преподавателей', 'SELECT COUNT(*) n FROM teaching_assignments WHERE group_id=?'], ['занятий в расписании', 'SELECT COUNT(*) n FROM schedule_entries WHERE group_id=?']],
    table: 'study_groups'
  },
  subjects: {
    label: 'Дисциплина',
    validate: async (b) => { if (!str(b.name)) fail(400, 'Укажите название дисциплины'); return [intOrNull(b.departmentId), str(b.name, 180), str(b.code, 50) || null]; },
    insert: 'INSERT INTO subjects(department_id,name,code) VALUES(?,?,?)',
    update: 'UPDATE subjects SET department_id=?,name=?,code=? WHERE id=?',
    deps: [['назначений преподавателей', 'SELECT COUNT(*) n FROM teaching_assignments WHERE subject_id=?'], ['занятий в расписании', 'SELECT COUNT(*) n FROM schedule_entries WHERE subject_id=?']],
    table: 'subjects'
  },
  assignments: {
    label: 'Назначение',
    validate: async (b) => {
      const t = intOrNull(b.teacherId), s = intOrNull(b.subjectId), g = intOrNull(b.groupId);
      if (!t || !s || !g) fail(400, 'Выберите преподавателя, дисциплину и группу');
      const [u] = await pool.execute("SELECT id FROM users WHERE id=? AND role='teacher'", [t]);
      if (!u.length) fail(400, 'Выбранный пользователь не является преподавателем');
      return [t, s, g, str(b.academicYear, 20) || '2026/2027'];
    },
    insert: 'INSERT INTO teaching_assignments(teacher_id,subject_id,group_id,academic_year) VALUES(?,?,?,?)',
    update: 'UPDATE teaching_assignments SET teacher_id=?,subject_id=?,group_id=?,academic_year=? WHERE id=?',
    deps: [['домашних заданий', 'SELECT COUNT(*) n FROM homework WHERE assignment_id=?'], ['оценок в журнале', 'SELECT COUNT(*) n FROM journal_grades WHERE assignment_id=?'],
      ['занятий в расписании', 'SELECT COUNT(*) n FROM schedule_entries se JOIN teaching_assignments ta ON ta.teacher_id=se.teacher_id AND ta.subject_id=se.subject_id AND ta.group_id=se.group_id WHERE ta.id=?']],
    table: 'teaching_assignments'
  }
};

async function afterStructureChange(type, id, req) {
  if (type === 'groups') await syncGroupChat(null, id, req.auth.userId);
  if (type === 'assignments') {
    const [r] = await pool.execute('SELECT teacher_id,group_id FROM teaching_assignments WHERE id=?', [id]);
    if (r.length) { await syncGroupChat(null, r[0].group_id, req.auth.userId); }
  }
}

router.post('/admin/structure/:type', asyncRoute(async (req, res) => {
  const def = structure[req.params.type];
  if (!def) fail(404, 'Неизвестный тип учебной структуры');
  const [r] = await pool.execute(def.insert, await def.validate(req.body || {}));
  await afterStructureChange(req.params.type, r.insertId, req);
  await audit(req, 'structure.create', req.params.type, r.insertId, req.body);
  res.status(201).json({ id: r.insertId, message: 'Запись добавлена' });
}));

router.put('/admin/structure/:type/:id', asyncRoute(async (req, res) => {
  const def = structure[req.params.type];
  if (!def) fail(404, 'Неизвестный тип учебной структуры');
  const id = Number(req.params.id);
  const [cur] = await pool.execute(`SELECT * FROM ${def.table} WHERE id=?`, [id]);
  if (!cur.length) fail(404, 'Запись не найдена');
  const values = await def.validate(req.body || {});
  if (req.params.type === 'assignments') {
    const [t, s, g] = values, c = cur[0];
    if (Number(c.teacher_id) !== t || Number(c.subject_id) !== s || Number(c.group_id) !== g) {
      for (const [label, sql] of def.deps) if (await count(sql, [id])) fail(409, `Нельзя изменить преподавателя, дисциплину или группу: есть связанных записей (${label}). Можно изменить только учебный год.`);
    }
  }
  const oldGroup = req.params.type === 'assignments' ? cur[0].group_id : null;
  await tx(async (c) => {
    await c.execute(def.update, [...values, id]);
    if (req.params.type === 'groups') {
      const [dir] = values[0] ? await c.execute('SELECT faculty_id FROM study_directions WHERE id=?', [values[0]]) : [[]];
      await c.execute('UPDATE student_profiles SET direction_id=?,faculty_id=COALESCE(?,faculty_id) WHERE group_id=?', [values[0], dir[0]?.faculty_id ?? null, id]);
    }
  });
  await afterStructureChange(req.params.type, id, req);
  if (oldGroup) await syncGroupChat(null, oldGroup, req.auth.userId);
  await audit(req, 'structure.update', req.params.type, id, req.body);
  res.json({ message: 'Запись обновлена' });
}));

router.delete('/admin/structure/:type/:id', asyncRoute(async (req, res) => {
  const def = structure[req.params.type];
  if (!def) fail(404, 'Неизвестный тип учебной структуры');
  const id = Number(req.params.id);
  const [cur] = await pool.execute(`SELECT * FROM ${def.table} WHERE id=?`, [id]);
  if (!cur.length) fail(404, 'Запись не найдена');
  const blockers = [];
  for (const [label, sql] of def.deps) { const n = await count(sql, [id]); if (n) blockers.push(`${label}: ${n}`); }
  if (blockers.length) fail(409, `Удаление невозможно, есть связанные данные — ${blockers.join(', ')}.`);
  if (req.params.type === 'groups') {
    const [ch] = await pool.execute("SELECT id,(SELECT COUNT(*) FROM messages m WHERE m.chat_id=chats.id) msgs FROM chats WHERE chat_type='group' AND group_id=?", [id]);
    for (const c of ch) if (!c.msgs) await pool.execute('DELETE FROM chats WHERE id=?', [c.id]);
  }
  await pool.execute(`DELETE FROM ${def.table} WHERE id=?`, [id]);
  if (req.params.type === 'assignments') await syncGroupChat(null, cur[0].group_id, req.auth.userId);
  await audit(req, 'structure.delete', req.params.type, id, cur[0]);
  res.json({ message: 'Запись удалена' });
}));

router.get('/admin/audit', asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const [rows] = await pool.query(`SELECT a.id,a.action,a.entity_type AS entityType,a.entity_id AS entityId,a.details,a.ip_address AS ip,a.created_at AS createdAt,u.full_name AS actorName
    FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT ${limit}`);
  res.json({ logs: rows });
}));

router.delete('/admin/homework/:id/force', asyncRoute(async (req, res) => {
  const [files] = await pool.execute('SELECT sf.storage_name FROM submission_files sf JOIN submissions s ON s.id=sf.submission_id WHERE s.homework_id=?', [req.params.id]);
  const [r] = await pool.execute('DELETE FROM homework WHERE id=?', [req.params.id]);
  if (!r.affectedRows) fail(404, 'Задание не найдено');
  for (const f of files) fs.rm(path.join(uploadDir, f.storage_name), { force: true }, () => {});
  await audit(req, 'homework.force_delete', 'homework', Number(req.params.id), { files: files.length });
  res.json({ message: 'Задание и все сданные работы удалены' });
}));

export default router;
