import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../src/app.js';
import { pool } from '../src/db.js';
import { uploadDir } from '../src/paths.js';

const ADMIN = { email: process.env.TEST_ADMIN_EMAIL || 'admin@nngasu.local', password: process.env.TEST_ADMIN_PASSWORD || 'AdminDemo2026!' };
const sfx = `t${Date.now().toString(36)}`;
const PASS = 'TestPassw0rd!2026';
let server, base;
const ids = { users: [], groups: [], directions: [], departments: [], faculties: [], subjects: [] };
const s = {}; // cookies по ролям
const ctx = {};

async function api(who, method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie: s[who] || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, headers: r.headers };
}
async function login(who, email, password) {
  const r = await api(null, 'POST', '/auth/login', { email, password });
  assert.equal(r.status, 200, `login ${who}: ${JSON.stringify(r.data)}`);
  s[who] = (r.headers.get('set-cookie') || '').split(';')[0];
}
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('test')]).toString('base64');
const create = async (type, body) => { const r = await api('admin', 'POST', `/admin/structure/${type}`, body); assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data.id; };

before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  await login('admin', ADMIN.email, ADMIN.password);
  ctx.faculty = await create('faculties', { name: `Фак ${sfx}` });
  ctx.dept = await create('departments', { facultyId: ctx.faculty, name: `Каф ${sfx}` });
  ctx.dir = await create('directions', { facultyId: ctx.faculty, name: `Напр ${sfx}`, code: '00.00.00' });
  ctx.g1 = await create('groups', { directionId: ctx.dir, name: `ГА-${sfx}`, yearOfStudy: 1 });
  ctx.g2 = await create('groups', { directionId: ctx.dir, name: `ГБ-${sfx}`, yearOfStudy: 1 });
  ctx.subject = await create('subjects', { departmentId: ctx.dept, name: `Предмет ${sfx}`, code: 'T-1' });
  ctx.subject2 = await create('subjects', { departmentId: ctx.dept, name: `Предмет2 ${sfx}`, code: 'T-2' });
});

after(async () => {
  const u = (await pool.query('SELECT id FROM users WHERE email LIKE ?', [`%.${sfx}@test.local`]))[0].map((x) => x.id);
  const groups = (await pool.query('SELECT id FROM study_groups WHERE name LIKE ?', [`%${sfx}`]))[0].map((x) => x.id);
  const q = (sql, p) => pool.query(sql, p);
  if (groups.length) {
    const [files] = await q('SELECT sf.storage_name FROM submission_files sf JOIN submissions s ON s.id=sf.submission_id JOIN homework h ON h.id=s.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE ta.group_id IN (?)', [groups]);
    for (const f of files) fs.rmSync(path.join(uploadDir, f.storage_name), { force: true });
    await q('DELETE h FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE ta.group_id IN (?)', [groups]);
    await q('DELETE FROM schedule_entries WHERE group_id IN (?)', [groups]);
    await q('DELETE FROM teaching_assignments WHERE group_id IN (?)', [groups]);
    await q("DELETE FROM chats WHERE chat_type='group' AND group_id IN (?)", [groups]);
  }
  if (u.length) {
    await q('DELETE FROM messages WHERE sender_id IN (?)', [u]);
    await q('DELETE FROM chats WHERE created_by IN (?)', [u]);
    await q('DELETE FROM registration_requests WHERE user_id IN (?)', [u]);
    await q('DELETE FROM users WHERE id IN (?)', [u]);
  }
  await q("DELETE FROM chats WHERE chat_type='direct' AND NOT EXISTS(SELECT 1 FROM chat_members m WHERE m.chat_id=chats.id) AND created_at>DATE_SUB(NOW(), INTERVAL 1 HOUR)");
  if (groups.length) await q('DELETE FROM study_groups WHERE id IN (?)', [groups]);
  await q('DELETE FROM subjects WHERE name LIKE ?', [`%${sfx}`]);
  await q('DELETE FROM study_directions WHERE name LIKE ?', [`%${sfx}`]);
  await q('DELETE FROM departments WHERE name LIKE ?', [`%${sfx}`]);
  await q('DELETE FROM faculties WHERE name LIKE ?', [`%${sfx}`]);
  await pool.query("DELETE FROM chat_members WHERE chat_id IN (SELECT id FROM chats WHERE chat_type='teachers') AND user_id NOT IN (SELECT id FROM users)");
  await new Promise((r) => server.close(r));
  await pool.end();
});

test('регистрация: обязательные учебные поля и согласованность', async () => {
  const base1 = { fullName: 'Тестов Тест', email: `bad.${sfx}@test.local`, password: PASS, role: 'student' };
  assert.equal((await api(null, 'POST', '/auth/register', base1)).status, 400, 'без факультета/группы');
  assert.equal((await api(null, 'POST', '/auth/register', { ...base1, facultyId: ctx.faculty, departmentId: ctx.dept, directionId: ctx.dir })).status, 400, 'без группы');
  assert.equal((await api(null, 'POST', '/auth/register', { ...base1, password: 'short', facultyId: ctx.faculty, departmentId: ctx.dept, directionId: ctx.dir, groupId: ctx.g1 })).status, 400, 'короткий пароль');
  const otherDir = await create('directions', { facultyId: ctx.faculty, name: `Напр2 ${sfx}`, code: '00.00.01' });
  assert.equal((await api(null, 'POST', '/auth/register', { ...base1, facultyId: ctx.faculty, departmentId: ctx.dept, directionId: otherDir, groupId: ctx.g1 })).status, 400, 'группа не из направления');
  const pub = await api(null, 'GET', '/public/meta');
  assert.equal(pub.status, 200);
  assert.ok(pub.data.groups.some((g) => g.id === ctx.g1));
});

test('полный сценарий: преподаватель, расписание, ДЗ, журнал, чаты', async () => {
  // студенты
  const em = (n) => `${n}.${sfx}@test.local`;
  const reg = async (n, g) => (await api(null, 'POST', '/auth/register', { fullName: `Студентов ${n}`, email: em(n), password: PASS, role: 'student', facultyId: ctx.faculty, departmentId: ctx.dept, directionId: ctx.dir, groupId: g })).status;
  assert.equal(await reg('stud1', ctx.g1), 201);
  assert.equal(await reg('stud2', ctx.g1), 201);
  await login('st1', em('stud1'), PASS);
  await login('st2', em('stud2'), PASS);

  // преподаватель: заявка -> подтверждение
  const t = await api(null, 'POST', '/auth/register', { fullName: 'Преподов Препод', email: em('teach1'), password: PASS, role: 'teacher', facultyId: ctx.faculty, departmentId: ctx.dept });
  assert.equal(t.status, 201);
  assert.equal((await api(null, 'POST', '/auth/login', { email: em('teach1'), password: PASS })).status, 403, 'вход до подтверждения');
  const regs = (await api('admin', 'GET', '/admin/registrations')).data.registrations;
  const req = regs.find((x) => x.email === em('teach1'));
  assert.equal((await api('admin', 'PATCH', `/admin/registrations/${req.id}`, { status: 'approved' })).status, 200);
  await login('t1', em('teach1'), PASS);
  const teacherId = (await api('t1', 'GET', '/auth/me')).data.user.id;
  const t2 = await api(null, 'POST', '/auth/register', { fullName: 'Другой Препод', email: em('teach2'), password: PASS, role: 'teacher', facultyId: ctx.faculty, departmentId: ctx.dept });
  assert.equal(t2.status, 201);
  const req2 = (await api('admin', 'GET', '/admin/registrations')).data.registrations.find((x) => x.email === em('teach2'));
  await api('admin', 'PATCH', `/admin/registrations/${req2.id}`, { status: 'approved' });
  await login('t2', em('teach2'), PASS);

  // назначения
  const asg = await create('assignments', { teacherId, subjectId: ctx.subject, groupId: ctx.g1, academicYear: '2026/2027' });

  // --- расписание
  const lesson = { subjectId: ctx.subject, groupId: ctx.g1, weekday: 2, weekType: 'both', startsAt: '10:00', endsAt: '11:30', room: `R-${sfx}`, lessonType: 'practice' };
  let r = await api('t1', 'POST', '/schedule', lesson);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const lessonId = r.data.id;
  assert.equal((await api('t1', 'POST', '/schedule', { ...lesson, startsAt: '11:00', endsAt: '12:00' })).status, 409, 'пересечение группы/преподавателя');
  assert.equal((await api('t2', 'POST', '/schedule', { ...lesson, groupId: ctx.g2 })).status, 403, 'чужое назначение');
  r = await api('t1', 'PUT', `/schedule/${lessonId}`, { ...lesson, startsAt: '10:00', endsAt: '11:00', room: `R2-${sfx}` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sched = (await api('st1', 'GET', '/schedule')).data.schedule;
  assert.ok(sched.length >= 1 && sched.every((x) => x.groupId === ctx.g1), 'студент видит только свою группу по умолчанию');
  assert.equal(sched.find((x) => x.id === lessonId).endsAt, '11:00');
  const other = (await api('st1', 'GET', `/schedule?groupId=${ctx.g2}`)).data.schedule;
  assert.ok(other.every((x) => x.groupId === ctx.g2), 'можно явно выбрать другую группу');
  assert.equal((await api('st1', 'POST', '/schedule', lesson)).status, 403);

  // --- домашнее задание
  const deadline = new Date(Date.now() + 86400000).toISOString();
  r = await api('t1', 'POST', '/homework', { assignmentId: asg, title: 'ДЗ 1', description: 'описание', deadlineAt: deadline });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const hwId = r.data.id;
  assert.equal((await api('t2', 'PUT', `/homework/${hwId}`, { title: 'x', deadlineAt: deadline })).status, 403);
  assert.equal((await api('t1', 'PUT', `/homework/${hwId}`, { title: 'ДЗ 1 (ред.)', deadlineAt: deadline })).status, 200);
  assert.equal((await api('st1', 'POST', `/homework/${hwId}/submit`, { note: '' })).status, 400, 'пустая сдача');
  const fake = await api('st1', 'POST', `/homework/${hwId}/submit`, { attachments: [{ name: 'a.pdf', data: png() }] });
  assert.equal(fake.status, 400, 'PNG под видом PDF отклоняется');
  const exe = await api('st1', 'POST', `/homework/${hwId}/submit`, { attachments: [{ name: 'a.exe', data: png() }] });
  assert.equal(exe.status, 400);
  r = await api('st1', 'POST', `/homework/${hwId}/submit`, { note: 'готово', attachments: [{ name: 'img1.png', data: png() }, { name: 'img2.png', data: png() }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const subId = r.data.id;
  assert.equal((await api('st2', 'GET', `/submissions/${subId}/attempts`)).status, 403, 'чужая работа недоступна');
  const att = (await api('t1', 'GET', `/submissions/${subId}/attempts`)).data.attempts;
  assert.equal(att.length, 1);
  assert.equal(att[0].files.length, 2);
  const dl = await fetch(base + att[0].files[0].url.replace('/api', ''), { headers: { cookie: s.t1 } });
  assert.equal(dl.status, 200);
  assert.equal((await fetch(base + att[0].files[0].url.replace('/api', ''), { headers: { cookie: s.t2 } })).status, 403);

  // оценка + история + повторная сдача
  assert.equal((await api('t2', 'POST', `/submissions/${subId}/grade`, { gradeValue: '5' })).status, 403);
  assert.equal((await api('t1', 'POST', `/submissions/${subId}/grade`, { gradeValue: '4', comment: 'хорошо' })).status, 200);
  assert.equal((await api('t1', 'POST', `/submissions/${subId}/grade`, { gradeValue: '5', comment: 'отлично' })).status, 200);
  const hist = (await api('st1', 'GET', `/grade-history?source=homework&refId=${subId}`)).data.history;
  assert.equal(hist.length, 2);
  assert.equal(hist[0].oldValue, '4');
  assert.equal((await api('st1', 'POST', `/homework/${hwId}/submit`, { note: 'ещё раз' })).status, 409, 'повторная сдача после проверки запрещена');
  assert.equal((await api('t1', 'POST', `/submissions/${subId}/allow-resubmit`)).status, 200);
  r = await api('st1', 'POST', `/homework/${hwId}/submit`, { note: 'исправил' });
  assert.equal(r.status, 201);
  assert.equal((await api('t1', 'GET', `/submissions/${subId}/attempts`)).data.attempts.length, 2);
  assert.equal((await api('t1', 'DELETE', `/homework/${hwId}`)).status, 409, 'задание со сданными работами не удаляется');

  // --- журнал по календарю
  const today = new Date().toISOString().slice(0, 10);
  const st1Id = (await api('st1', 'GET', '/auth/me')).data.user.id;
  assert.equal((await api('t2', 'GET', `/journal?assignmentId=${asg}`)).status, 403);
  const j = (await api('t1', 'GET', `/journal?assignmentId=${asg}`)).data;
  assert.equal(j.students.length, 2);
  assert.ok(j.lessons.length > 0, 'в календаре есть дни занятий по расписанию');
  assert.equal((await api('t1', 'POST', '/journal', { assignmentId: asg, studentId: st1Id, lessonDate: '2999-01-01', gradeValue: '5' })).status, 400, 'будущая дата');
  assert.equal((await api('t1', 'POST', '/journal', { assignmentId: asg, studentId: st1Id, lessonDate: today, gradeValue: '3', comment: 'тест' })).status, 200);
  assert.equal((await api('t1', 'POST', '/journal', { assignmentId: asg, studentId: st1Id, lessonDate: today, gradeValue: '4' })).status, 200);
  const grades = (await api('st1', 'GET', '/grades')).data.grades;
  const jg = grades.find((g) => g.source === 'journal');
  assert.equal(jg.gradeValue, '4');
  assert.ok(grades.some((g) => g.source === 'homework'));
  assert.equal((await api('st1', 'GET', `/grade-history?source=journal&refId=${jg.refId}`)).data.history.length, 2);
  assert.equal((await api('st2', 'GET', `/grade-history?source=journal&refId=${jg.refId}`)).status, 403);
  assert.equal((await api('st2', 'POST', '/journal', { assignmentId: asg, studentId: st1Id, lessonDate: today, gradeValue: '5' })).status, 403);
  assert.equal((await api('t1', 'POST', '/journal', { assignmentId: asg, studentId: st1Id, lessonDate: today, gradeValue: null })).status, 200);
  assert.ok(!(await api('st1', 'GET', '/grades')).data.grades.some((g) => g.source === 'journal'));

  // --- чаты
  let chats = (await api('st1', 'GET', '/chats')).data.chats;
  const groupChats = chats.filter((c) => c.chatType === 'group');
  assert.equal(groupChats.length, 1, 'один чат группы');
  const gcId = groupChats[0].id;
  assert.ok(groupChats[0].title.includes(`ГА-${sfx}`));
  assert.equal((await api('st1', 'GET', '/chats')).data.chats.filter((c) => c.chatType === 'group').length, 1, 'повторный вызов не создаёт дубликатов');
  const tChats = (await api('t1', 'GET', '/chats')).data.chats;
  assert.ok(tChats.some((c) => c.id === gcId), 'преподаватель в чате группы по назначению');
  const teachersChat = tChats.find((c) => c.chatType === 'teachers');
  assert.ok(teachersChat, 'есть общий чат преподавателей');
  assert.ok((await api('t2', 'GET', '/chats')).data.chats.some((c) => c.id === teachersChat.id));
  assert.equal((await api('st1', 'GET', `/chats/${teachersChat.id}/messages`)).status, 403, 'студент не видит чат преподавателей');

  assert.equal((await api('st1', 'POST', `/chats/${gcId}/messages`, { body: 'привет группа' })).status, 201);
  chats = (await api('st2', 'GET', '/chats')).data.chats;
  assert.equal(chats.find((c) => c.id === gcId).unreadCount, 1, 'непрочитанное сообщение');
  const msgs = (await api('st2', 'GET', `/chats/${gcId}/messages`)).data.messages;
  assert.equal(msgs.length, 1);
  assert.equal((await api('st2', 'GET', '/chats')).data.chats.find((c) => c.id === gcId).unreadCount, 0, 'после открытия прочитано');
  assert.equal((await api('st2', 'PATCH', `/chats/${gcId}/messages/${msgs[0].id}`, { body: 'чужое' })).status, 403);
  assert.equal((await api('st1', 'PATCH', `/chats/${gcId}/messages/${msgs[0].id}`, { body: 'привет, группа!' })).status, 200);
  const withFile = await api('st1', 'POST', `/chats/${gcId}/messages`, { body: '', attachment: { name: 'p.png', data: png() } });
  assert.equal(withFile.status, 201);
  const m2 = (await api('st2', 'GET', `/chats/${gcId}/messages`)).data.messages;
  assert.equal(m2.at(-1).attachments.length, 1);
  assert.equal((await fetch(base + m2.at(-1).attachments[0].url.replace('/api', ''), { headers: { cookie: s.st2 } })).status, 200);
  assert.equal((await api('st1', 'DELETE', `/chats/${gcId}/messages/${m2.at(-1).id}`)).status, 200);
  assert.equal((await api('st2', 'GET', `/chats/${gcId}/messages`)).data.messages.at(-1).deleted, true);
  const members = (await api('st1', 'GET', `/chats/${gcId}/members`)).data.members;
  assert.ok(members.length >= 3 && members.some((m) => m.role === 'teacher'));

  // личные чаты по правилу кафедры
  const contacts = (await api('t2', 'GET', '/chat-contacts')).data.contacts;
  assert.ok(contacts.some((c) => c.id === st1Id), 'преподаватель кафедры видит студента кафедры без назначения');
  r = await api('t2', 'POST', '/chats', { memberIds: [st1Id] });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.data));
  const again = await api('t2', 'POST', '/chats', { memberIds: [st1Id] });
  assert.equal(again.data.id, r.data.id, 'личный чат не дублируется');
  assert.equal((await api('st1', 'POST', '/chats', { memberIds: [1] })).status, 201, 'студент пишет администратору');
  const foreign = await api('t1', 'GET', '/chat-contacts');
  assert.ok(foreign.data.groups.some((g) => g.id === ctx.g1));
  assert.equal((await api('st1', 'POST', '/chats', { groupId: ctx.g2 })).status, 403);

  // перевод студента в другую группу
  const st2Id = (await api('st2', 'GET', '/auth/me')).data.user.id;
  r = await api('admin', 'PATCH', `/admin/users/${st2Id}`, { fullName: 'Студентов stud2', facultyId: ctx.faculty, departmentId: ctx.dept, directionId: ctx.dir, groupId: ctx.g2 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await api('st2', 'GET', `/chats/${gcId}/messages`)).status, 403, 'доступ к старому чату закрыт');
  const newChats = (await api('st2', 'GET', '/chats')).data.chats.filter((c) => c.chatType === 'group');
  assert.equal(newChats.length, 1);
  assert.notEqual(newChats[0].id, gcId);
  assert.equal((await api('st1', 'GET', `/chats/${gcId}/messages`)).data.messages.length >= 1, true, 'история старой группы сохранена');
  assert.equal((await api('admin', 'PATCH', `/admin/users/${st2Id}`, { fullName: 'Студентов stud2', facultyId: ctx.faculty, departmentId: ctx.dept, directionId: ctx.dir, groupId: ctx.g2 })).status, 200);
  assert.equal((await pool.query('SELECT COUNT(*) n FROM chat_members WHERE user_id=?', [st2Id]))[0][0].n >= 1, true);
  assert.equal((await api('admin', 'PATCH', `/admin/users/${st2Id}`, { fullName: 'Студентов stud2', groupId: ctx.g2, directionId: 999999 })).status, 400);

  // --- блокировка: уже выданная сессия перестаёт работать
  assert.equal((await api('st1', 'GET', '/auth/me')).status, 200);
  assert.equal((await api('admin', 'PATCH', `/admin/users/${st1Id}/status`, { status: 'blocked' })).status, 200);
  assert.equal((await api('st1', 'GET', '/auth/me')).status, 401, 'заблокированный пользователь сразу теряет доступ');
  assert.equal((await api('st1', 'GET', '/chats')).status, 401);
  assert.equal((await api('admin', 'PATCH', `/admin/users/${st1Id}/status`, { status: 'active' })).status, 200);

  // --- управление учебной структурой
  assert.equal((await api('admin', 'DELETE', `/admin/structure/groups/${ctx.g1}`)).status, 409, 'группа со студентами не удаляется');
  assert.equal((await api('admin', 'PUT', `/admin/structure/subjects/${ctx.subject2}`, { name: `Предмет2 ${sfx}`, code: 'T-22', departmentId: ctx.dept })).status, 200);
  assert.equal((await api('admin', 'DELETE', `/admin/structure/subjects/${ctx.subject2}`)).status, 200);
  assert.equal((await api('admin', 'DELETE', `/admin/structure/assignments/${asg}`)).status, 409, 'назначение с заданиями не удаляется');
  assert.equal((await api('t1', 'GET', '/admin/users')).status, 403);
  const audit = (await api('admin', 'GET', '/admin/audit?limit=20')).data.logs;
  assert.ok(audit.some((l) => l.action === 'user.block'), 'действия администратора пишутся в аудит');
});

test('восстановление пароля не раскрывает наличие почты и защищено токеном', async () => {
  const known = await api(null, 'POST', '/auth/forgot-password', { email: ADMIN.email });
  const unknown = await api(null, 'POST', '/auth/forgot-password', { email: `nobody.${sfx}@test.local` });
  assert.equal(known.status, 200);
  assert.deepEqual(known.data, unknown.data);
  assert.equal((await api(null, 'POST', '/auth/reset-password', { token: 'bad', password: PASS })).status, 400);
  assert.equal((await api(null, 'POST', '/auth/verify-email', { token: 'bad' })).status, 400);
});

test('неавторизованный доступ закрыт', async () => {
  for (const url of ['/auth/me', '/meta', '/schedule', '/homework', '/grades', '/chats', '/admin/users', '/journal']) {
    assert.equal((await api(null, 'GET', url)).status, 401, url);
  }
});
