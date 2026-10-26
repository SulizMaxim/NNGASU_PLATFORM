import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import 'dotenv/config';
import { pool } from './db.js';
import { signToken, requireAuth, requireRole } from './auth.js';

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, '../uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const port = Number(process.env.PORT || 4000);
const clientOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
app.use(helmet());
app.use(cors({ origin: clientOrigin, credentials: true }));
app.use(express.json({ limit: '8mb' }));
app.use(cookieParser());
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: true, legacyHeaders: false }));

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok', database: 'connected' }); }
  catch { res.status(503).json({ status: 'error', database: 'unavailable' }); }
});

app.post('/api/auth/register', async (req, res, next) => {
  const { fullName, email, password, role, facultyId, departmentId, directionId, groupId } = req.body || {};
  if (!fullName?.trim() || !email?.trim() || typeof password !== 'string' || password.length < 10) {
    return res.status(400).json({ error: 'Укажите ФИО, почту и пароль длиной не менее 10 символов.' });
  }
  if (!['student', 'teacher'].includes(role)) return res.status(400).json({ error: 'Допустимые роли: student или teacher.' });
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const [existing] = await pool.execute('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
    if (existing.length) return res.status(409).json({ error: 'Пользователь с такой почтой уже существует.' });
    const hash = await bcrypt.hash(password, 12);
    const status = role === 'teacher' ? 'pending' : 'active';
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.execute('INSERT INTO users (full_name,email,password_hash,role,status) VALUES (?,?,?,?,?)', [fullName.trim(), normalizedEmail, hash, role, status]);
      if (role === 'teacher') {
        await conn.execute('INSERT INTO teacher_profiles (user_id,faculty_id,department_id) VALUES (?,?,?)', [result.insertId, facultyId || null, departmentId || null]);
        await conn.execute("INSERT INTO registration_requests (user_id,status) VALUES (?, 'pending')", [result.insertId]);
      } else {
        await conn.execute('INSERT INTO student_profiles (user_id,faculty_id,department_id,direction_id,group_id) VALUES (?,?,?,?,?)', [result.insertId, facultyId || null, departmentId || null, directionId || null, groupId || null]);
      }
      await conn.commit();
      res.status(201).json({ message: role === 'teacher' ? 'Заявка отправлена администратору. Доступ откроется после подтверждения.' : 'Регистрация завершена. Можно войти.', status });
    } catch (err) { await conn.rollback(); throw err; }
    finally { conn.release(); }
  } catch (err) { next(err); }
});

app.post('/api/auth/login', async (req, res, next) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Введите почту и пароль.' });
  try {
    const [rows] = await pool.execute('SELECT id, full_name, email, password_hash, role, status FROM users WHERE email = ?', [String(email).trim().toLowerCase()]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) return res.status(401).json({ error: 'Неверная почта или пароль.' });
    if (user.status === 'pending') return res.status(403).json({ error: 'Заявка преподавателя ещё не подтверждена администратором.' });
    if (user.status !== 'active') return res.status(403).json({ error: 'Учётная запись недоступна. Обратитесь к администратору.' });
    const token = signToken(user);
    res.cookie('nngasu_session', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000, path: '/' });
    res.json({ user: { id: user.id, fullName: user.full_name, email: user.email, role: user.role } });
  } catch (err) { next(err); }
});

app.post('/api/auth/logout', (_req, res) => { res.clearCookie('nngasu_session', { httpOnly: true, sameSite: 'lax', path: '/' }); res.json({ message: 'Вы вышли из системы.' }); });
app.get('/api/auth/me', requireAuth, async (req, res, next) => {
  try {
    const [rows] = await pool.execute('SELECT id,full_name,email,role,status FROM users WHERE id = ?', [req.auth.userId]);
    const user = rows[0];
    if (!user || user.status !== 'active') return res.status(401).json({ error: 'Учётная запись недоступна.' });
    res.json({ user: { id: user.id, fullName: user.full_name, email: user.email, role: user.role } });
  } catch (err) { next(err); }
});

app.get('/api/admin/users', requireAuth, requireRole('admin'), async (_req, res, next) => {
  try {
    const [rows] = await pool.query('SELECT id,full_name AS fullName,email,role,status,created_at AS createdAt FROM users ORDER BY created_at DESC');
    res.json({ users: rows });
  } catch (err) { next(err); }
});
app.get('/api/admin/registrations', requireAuth, requireRole('admin'), async (_req, res, next) => {
  try {
    const [rows] = await pool.query(`SELECT rr.id,rr.status,rr.created_at AS createdAt,rr.reason,u.id AS userId,u.full_name AS fullName,u.email,tp.faculty_id AS facultyId,tp.department_id AS departmentId FROM registration_requests rr JOIN users u ON u.id=rr.user_id LEFT JOIN teacher_profiles tp ON tp.user_id=u.id ORDER BY rr.created_at DESC`);
    res.json({ registrations: rows });
  } catch (err) { next(err); }
});
app.patch('/api/admin/registrations/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
  const { status, reason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Статус должен быть approved или rejected.' });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute('SELECT user_id,status FROM registration_requests WHERE id=? FOR UPDATE', [req.params.id]);
    if (!rows.length) { await conn.rollback(); return res.status(404).json({ error: 'Заявка не найдена.' }); }
    if (rows[0].status !== 'pending') { await conn.rollback(); return res.status(409).json({ error: 'Заявка уже обработана.' }); }
    const userStatus = status === 'approved' ? 'active' : 'rejected';
    await conn.execute('UPDATE registration_requests SET status=?,reason=?,reviewed_by=?,reviewed_at=NOW() WHERE id=?', [status, String(reason).slice(0,500), req.auth.userId, req.params.id]);
    await conn.execute('UPDATE users SET status=? WHERE id=?', [userStatus, rows[0].user_id]);
    await conn.commit();
    res.json({ message: status === 'approved' ? 'Заявка подтверждена.' : 'Заявка отклонена.' });
  } catch (err) { await conn.rollback(); next(err); }
  finally { conn.release(); }
});

// Academic data APIs. Every query is scoped by the authenticated role and/or ownership.
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const activeUser = async (id) => { const [r] = await pool.execute("SELECT id,role,status FROM users WHERE id=?", [id]); return r[0]; };
const notify = async (userId, type, title, body, targetUrl = null) => pool.execute('INSERT INTO notifications (user_id,notification_type,title,body,target_url) VALUES (?,?,?,?,?)', [userId,type,title,body,targetUrl]);

app.get('/api/meta', requireAuth, asyncRoute(async (req,res) => {
 const [faculties]=await pool.query('SELECT id,name FROM faculties ORDER BY name');
 const [departments]=await pool.query('SELECT id,faculty_id AS facultyId,name FROM departments ORDER BY name');
 const [directions]=await pool.query('SELECT id,faculty_id AS facultyId,code,name FROM study_directions ORDER BY name');
 const [groups]=await pool.query('SELECT id,direction_id AS directionId,name,year_of_study AS yearOfStudy FROM study_groups ORDER BY name');
 const [subjects]=await pool.query('SELECT id,department_id AS departmentId,name,code FROM subjects ORDER BY name');
 const [teachers]=await pool.query("SELECT id,full_name AS fullName FROM users WHERE role='teacher' AND status='active' ORDER BY full_name");
 const [assignments]=await pool.query(`SELECT ta.id,ta.teacher_id AS teacherId,ta.subject_id AS subjectId,ta.group_id AS groupId,s.name AS subjectName,g.name AS groupName,u.full_name AS teacherName FROM teaching_assignments ta JOIN subjects s ON s.id=ta.subject_id JOIN study_groups g ON g.id=ta.group_id JOIN users u ON u.id=ta.teacher_id ORDER BY s.name`);
 res.json({faculties,departments,directions,groups,subjects,teachers,assignments});
}));
app.post('/api/admin/structure/:type', requireAuth, requireRole('admin'), asyncRoute(async(req,res)=>{
 const b=req.body||{}; let result;
 switch(req.params.type){
 case 'faculties': if(!b.name?.trim()) return res.status(400).json({error:'Укажите название факультета'}); result=await pool.execute('INSERT INTO faculties(name) VALUES(?)',[b.name.trim()]); break;
 case 'departments': if(!b.name?.trim()||!b.facultyId) return res.status(400).json({error:'Нужны факультет и название кафедры'}); result=await pool.execute('INSERT INTO departments(faculty_id,name) VALUES(?,?)',[b.facultyId,b.name.trim()]); break;
 case 'directions': if(!b.name?.trim()||!b.facultyId) return res.status(400).json({error:'Нужны факультет и название направления'}); result=await pool.execute('INSERT INTO study_directions(faculty_id,code,name) VALUES(?,?,?)',[b.facultyId,b.code||null,b.name.trim()]); break;
 case 'groups': if(!b.name?.trim()) return res.status(400).json({error:'Укажите название группы'}); result=await pool.execute('INSERT INTO study_groups(direction_id,name,year_of_study) VALUES(?,?,?)',[b.directionId||null,b.name.trim(),b.yearOfStudy||null]); break;
 case 'subjects': if(!b.name?.trim()) return res.status(400).json({error:'Укажите название дисциплины'}); result=await pool.execute('INSERT INTO subjects(department_id,name,code) VALUES(?,?,?)',[b.departmentId||null,b.name.trim(),b.code||null]); break;
 case 'assignments': if(!b.teacherId||!b.subjectId||!b.groupId) return res.status(400).json({error:'Выберите преподавателя, дисциплину и группу'}); result=await pool.execute('INSERT INTO teaching_assignments(teacher_id,subject_id,group_id,academic_year) VALUES(?,?,?,?)',[b.teacherId,b.subjectId,b.groupId,b.academicYear||'2026/2027']); break;
 default:return res.status(404).json({error:'Неизвестный тип учебной структуры'});
 }
 res.status(201).json({id:result[0].insertId,message:'Запись добавлена'});
}));
app.get('/api/schedule', requireAuth, asyncRoute(async(req,res)=>{
 const params=[]; let where='1=1';
 if(req.auth.role==='student'){where+=' AND se.group_id=(SELECT group_id FROM student_profiles WHERE user_id=?)';params.push(req.auth.userId)}
 if(req.auth.role==='teacher'){where+=' AND se.teacher_id=?';params.push(req.auth.userId)}
 if(req.query.groupId && req.auth.role==='admin'){where+=' AND se.group_id=?';params.push(req.query.groupId)}
 const [rows]=await pool.execute(`SELECT se.id,se.weekday,se.week_type AS weekType,TIME_FORMAT(se.starts_at,'%H:%i') AS startsAt,TIME_FORMAT(se.ends_at,'%H:%i') AS endsAt,se.room,se.lesson_type AS lessonType,se.valid_from AS validFrom,se.valid_until AS validUntil,se.group_id AS groupId,g.name AS groupName,se.subject_id AS subjectId,s.name AS subjectName,se.teacher_id AS teacherId,u.full_name AS teacherName FROM schedule_entries se JOIN subjects s ON s.id=se.subject_id JOIN users u ON u.id=se.teacher_id JOIN study_groups g ON g.id=se.group_id WHERE ${where} ORDER BY se.weekday,se.starts_at`,params);res.json({schedule:rows});
}));
app.post('/api/schedule', requireAuth, requireRole('admin','teacher'), asyncRoute(async(req,res)=>{
 const b=req.body||{}; if(!b.subjectId||!b.groupId||!b.weekday||!b.startsAt||!b.endsAt) return res.status(400).json({error:'Заполните дисциплину, группу, день и время'});
 const teacherId=req.auth.role==='teacher'?req.auth.userId:Number(b.teacherId); if(!teacherId) return res.status(400).json({error:'Выберите преподавателя'});
 if(b.endsAt<=b.startsAt) return res.status(400).json({error:'Время окончания должно быть позже начала'});
 if(req.auth.role==='teacher'){const [a]=await pool.execute('SELECT id FROM teaching_assignments WHERE teacher_id=? AND subject_id=? AND group_id=?',[teacherId,b.subjectId,b.groupId]);if(!a.length)return res.status(403).json({error:'Нет назначения на эту дисциплину и группу'});}
 const [r]=await pool.execute('INSERT INTO schedule_entries(subject_id,teacher_id,group_id,weekday,week_type,starts_at,ends_at,room,lesson_type,valid_from,valid_until) VALUES(?,?,?,?,?,?,?,?,?,?,?)',[b.subjectId,teacherId,b.groupId,b.weekday,b.weekType||'both',b.startsAt,b.endsAt,b.room||null,['lecture','practice','lab'].includes(b.lessonType)?b.lessonType:'lecture',b.validFrom||null,b.validUntil||null]); await notifyRoleStudents(b.groupId,'schedule','Добавлено занятие',`В расписание добавлена дисциплина: ${b.subjectName||'занятие'}`);res.status(201).json({id:r.insertId});
}));
async function notifyRoleStudents(groupId,type,title,body){const [s]=await pool.execute('SELECT user_id FROM student_profiles WHERE group_id=?',[groupId]);for(const row of s) await notify(row.user_id,type,title,body,'/schedule');}
app.delete('/api/schedule/:id', requireAuth, requireRole('admin','teacher'), asyncRoute(async(req,res)=>{const [rows]=await pool.execute('SELECT teacher_id FROM schedule_entries WHERE id=?',[req.params.id]);if(!rows.length)return res.status(404).json({error:'Занятие не найдено'});if(req.auth.role==='teacher'&&Number(rows[0].teacher_id)!==req.auth.userId)return res.status(403).json({error:'Нет доступа'});await pool.execute('DELETE FROM schedule_entries WHERE id=?',[req.params.id]);res.json({message:'Удалено'});}));
app.get('/api/homework', requireAuth, asyncRoute(async(req,res)=>{
 let where='1=1',params=[]; if(req.auth.role==='student'){where+=' AND g.id=(SELECT group_id FROM student_profiles WHERE user_id=?)';params.push(req.auth.userId)} if(req.auth.role==='teacher'){where+=' AND ta.teacher_id=?';params.push(req.auth.userId)}
 const [rows]=await pool.execute(`SELECT h.id,h.title,h.description,h.published_at AS publishedAt,h.deadline_at AS deadlineAt,ta.id AS assignmentId,s.name AS subjectName,g.name AS groupName,u.full_name AS teacherName,sub.status AS submissionStatus,gr.grade_value AS gradeValue,sub.id AS submissionId FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id JOIN subjects s ON s.id=ta.subject_id JOIN study_groups g ON g.id=ta.group_id JOIN users u ON u.id=ta.teacher_id LEFT JOIN submissions sub ON sub.homework_id=h.id AND sub.student_id=? LEFT JOIN grades gr ON gr.submission_id=sub.id WHERE ${where} ORDER BY h.deadline_at`,[req.auth.userId,...params]);res.json({homework:rows});
}));
app.post('/api/homework', requireAuth, requireRole('admin','teacher'), asyncRoute(async(req,res)=>{const b=req.body||{};if(!b.assignmentId||!b.title?.trim()||!b.deadlineAt)return res.status(400).json({error:'Укажите дисциплину, название и срок сдачи'});const [a]=await pool.execute('SELECT id,teacher_id,group_id,subject_id FROM teaching_assignments WHERE id=?',[b.assignmentId]);if(!a.length)return res.status(404).json({error:'Назначение не найдено'});if(req.auth.role==='teacher'&&Number(a[0].teacher_id)!==req.auth.userId)return res.status(403).json({error:'Можно создавать задания только по своим дисциплинам'});const [r]=await pool.execute('INSERT INTO homework(assignment_id,title,description,deadline_at,created_by) VALUES(?,?,?,?,?)',[b.assignmentId,b.title.trim(),b.description||null,b.deadlineAt,req.auth.userId]);const [s]=await pool.execute('SELECT user_id FROM student_profiles WHERE group_id=?',[a[0].group_id]);for(const st of s)await notify(st.user_id,'homework','Новое домашнее задание',b.title,'/homework');res.status(201).json({id:r.insertId});}));
app.post('/api/homework/:id/submit', requireAuth, requireRole('student'), asyncRoute(async(req,res)=>{
 const [h]=await pool.execute('SELECT id,deadline_at FROM homework WHERE id=?',[req.params.id]);if(!h.length)return res.status(404).json({error:'Задание не найдено'});
 const [sp]=await pool.execute('SELECT group_id FROM student_profiles WHERE user_id=?',[req.auth.userId]);const [a]=await pool.execute('SELECT ta.group_id FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE h.id=?',[req.params.id]);if(!sp.length||!a.length||Number(sp[0].group_id)!==Number(a[0].group_id))return res.status(403).json({error:'Задание не предназначено вашей группе'});
 const attachment=req.body?.attachment;let fileBuffer=null,fileName='',mimeType='application/octet-stream';
 if(attachment){if(typeof attachment.data!=='string'||!attachment.name)return res.status(400).json({error:'Некорректный файл'});fileName=path.basename(String(attachment.name)).slice(0,255);mimeType=String(attachment.type||'application/octet-stream').slice(0,120);const allowed=/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|rtf|png|jpe?g|zip)$/i;if(!allowed.test(fileName))return res.status(400).json({error:'Формат файла не поддерживается. Разрешены PDF, Office, TXT, изображения и ZIP.'});fileBuffer=Buffer.from(attachment.data,'base64');if(!fileBuffer.length||fileBuffer.length>5*1024*1024)return res.status(413).json({error:'Размер файла должен быть не более 5 МБ'});}
 const [old]=await pool.execute('SELECT id FROM submissions WHERE homework_id=? AND student_id=?',[req.params.id,req.auth.userId]);let id;if(old.length){id=old[0].id;await pool.execute("UPDATE submissions SET status='submitted',submitted_at=NOW(),is_late=(NOW()>?),attempt_number=attempt_number+1 WHERE id=?",[h[0].deadline_at,id]);}else{const [r]=await pool.execute("INSERT INTO submissions(homework_id,student_id,status,submitted_at,is_late,attempt_number) VALUES(?,?,'submitted',NOW(),NOW()>?,1)",[req.params.id,req.auth.userId,h[0].deadline_at]);id=r.insertId;}
 await pool.execute('INSERT INTO submission_attempts(submission_id,attempt_number,submitted_at,note) SELECT id,attempt_number,submitted_at,? FROM submissions WHERE id=?',[String(req.body?.note||'').slice(0,500),id]);
 if(fileBuffer){const storageName=`${randomUUID()}${path.extname(fileName).toLowerCase()}`;const fullPath=path.join(uploadDir,storageName);try{fs.writeFileSync(fullPath,fileBuffer);await pool.execute('INSERT INTO submission_files(submission_id,original_name,storage_name,mime_type,size_bytes) VALUES(?,?,?,?,?)',[id,fileName,storageName,mimeType,fileBuffer.length]);}catch(err){try{fs.unlinkSync(fullPath)}catch{};throw err;}}
 const [teacherRows]=await pool.execute('SELECT ta.teacher_id,h.title FROM homework h JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE h.id=?',[req.params.id]);if(teacherRows.length)await notify(teacherRows[0].teacher_id,'submission','Работа отправлена на проверку',`${teacherRows[0].title} — новая сдача`,'/grades');res.status(201).json({id,message:'Работа отправлена на проверку',fileAttached:Boolean(fileBuffer)});
}));
app.get('/api/submissions/:id/files', requireAuth, asyncRoute(async(req,res)=>{const [sub]=await pool.execute('SELECT sub.id,sub.student_id,ta.teacher_id FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sub.id=?',[req.params.id]);if(!sub.length)return res.status(404).json({error:'Работа не найдена'});if(req.auth.role!=='admin'&&Number(sub[0].student_id)!==req.auth.userId&&!(req.auth.role==='teacher'&&Number(sub[0].teacher_id)===req.auth.userId))return res.status(403).json({error:'Нет доступа'});const [files]=await pool.execute('SELECT id,original_name AS originalName,mime_type AS mimeType,size_bytes AS sizeBytes FROM submission_files WHERE submission_id=? ORDER BY uploaded_at',[req.params.id]);res.json({files:files.map(f=>({...f,url:`/api/submission-files/${f.id}`}))});}));
app.get('/api/submission-files/:id', requireAuth, asyncRoute(async(req,res)=>{const [rows]=await pool.execute('SELECT sf.original_name,sf.storage_name,sf.mime_type,sub.student_id,ta.teacher_id FROM submission_files sf JOIN submissions sub ON sub.id=sf.submission_id JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sf.id=?',[req.params.id]);if(!rows.length)return res.status(404).json({error:'Файл не найден'});const f=rows[0];if(req.auth.role!=='admin'&&Number(f.student_id)!==req.auth.userId&&!(req.auth.role==='teacher'&&Number(f.teacher_id)===req.auth.userId))return res.status(403).json({error:'Нет доступа'});const fullPath=path.join(uploadDir,f.storage_name);if(!fs.existsSync(fullPath))return res.status(404).json({error:'Файл отсутствует на сервере'});res.setHeader('Content-Type',f.mime_type);res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);fs.createReadStream(fullPath).pipe(res);}));
app.get('/api/grades', requireAuth, asyncRoute(async(req,res)=>{let where='1=1',p=[];if(req.auth.role==='student'){where+=' AND sub.student_id=?';p.push(req.auth.userId)}if(req.auth.role==='teacher'){where+=' AND ta.teacher_id=?';p.push(req.auth.userId)}const [rows]=await pool.execute(`SELECT gr.id,gr.grade_value AS gradeValue,gr.comment,gr.graded_at AS gradedAt,u.full_name AS studentName,h.title AS homeworkTitle,s.name AS subjectName,sub.id AS submissionId,sub.status AS submissionStatus,sub.student_id AS studentId,ta.teacher_id AS teacherId FROM grades gr JOIN submissions sub ON sub.id=gr.submission_id JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id JOIN subjects s ON s.id=ta.subject_id JOIN users u ON u.id=sub.student_id WHERE ${where} ORDER BY gr.graded_at DESC`,p);res.json({grades:rows});}));
app.get('/api/submissions', requireAuth, requireRole('admin','teacher'), asyncRoute(async(req,res)=>{let where='1=1',p=[];if(req.auth.role==='teacher'){where+=' AND ta.teacher_id=?';p.push(req.auth.userId)}const [rows]=await pool.execute(`SELECT sub.id,sub.status,sub.submitted_at AS submittedAt,sub.is_late AS isLate,u.full_name AS studentName,u.id AS studentId,h.title AS homeworkTitle,s.name AS subjectName,gr.grade_value AS gradeValue,gr.comment,(SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id=sub.id) AS fileCount FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id JOIN subjects s ON s.id=ta.subject_id JOIN users u ON u.id=sub.student_id LEFT JOIN grades gr ON gr.submission_id=sub.id WHERE ${where} ORDER BY sub.submitted_at DESC`,p);res.json({submissions:rows});}));
app.post('/api/submissions/:id/grade', requireAuth, requireRole('admin','teacher'), asyncRoute(async(req,res)=>{const {gradeValue,comment=''}=req.body||{};if(!['2','3','4','5','pass','fail'].includes(String(gradeValue)))return res.status(400).json({error:'Недопустимая оценка'});const [r]=await pool.execute('SELECT sub.id,sub.student_id,h.title,ta.teacher_id FROM submissions sub JOIN homework h ON h.id=sub.homework_id JOIN teaching_assignments ta ON ta.id=h.assignment_id WHERE sub.id=?',[req.params.id]);if(!r.length)return res.status(404).json({error:'Работа не найдена'});if(req.auth.role==='teacher'&&Number(r[0].teacher_id)!==req.auth.userId)return res.status(403).json({error:'Нет доступа'});await pool.execute("INSERT INTO grades(submission_id,grade_value,comment,graded_by) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE grade_value=VALUES(grade_value),comment=VALUES(comment),graded_by=VALUES(graded_by),graded_at=NOW()",[req.params.id,String(gradeValue),String(comment).slice(0,2000),req.auth.userId]);await pool.execute("UPDATE submissions SET status='checked' WHERE id=?",[req.params.id]);await notify(r[0].student_id,'grade','Работа проверена',`Выставлена оценка: ${gradeValue} — ${r[0].title}`,'/grades');res.json({message:'Оценка сохранена'});}));
app.get('/api/chat-contacts', requireAuth, asyncRoute(async(req,res)=>{
 let rows=[];
 if(req.auth.role==='teacher'){
  [rows]=await pool.execute(`SELECT DISTINCT u.id,u.full_name AS fullName,u.email,g.name AS groupName
   FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN study_groups g ON g.id=sp.group_id
   JOIN teaching_assignments ta ON ta.group_id=sp.group_id AND ta.teacher_id=?
   WHERE u.role='student' AND u.status='active' ORDER BY u.full_name`,[req.auth.userId]);
 } else if(req.auth.role==='student'){
  [rows]=await pool.execute(`SELECT DISTINCT u.id,u.full_name AS fullName,u.email,s.name AS subjectName
   FROM student_profiles sp JOIN teaching_assignments ta ON ta.group_id=sp.group_id
   JOIN users u ON u.id=ta.teacher_id AND u.status='active' JOIN subjects s ON s.id=ta.subject_id
   WHERE sp.user_id=? AND u.role='teacher' ORDER BY u.full_name`,[req.auth.userId]);
 } else {
  [rows]=await pool.execute("SELECT id,full_name AS fullName,email,role FROM users WHERE status='active' AND id<>? ORDER BY full_name",[req.auth.userId]);
 }
 res.json({contacts:rows});
}));

app.get('/api/chats', requireAuth, asyncRoute(async(req,res)=>{const [rows]=await pool.execute(`SELECT c.id,c.chat_type AS chatType,c.title,c.group_id AS groupId,g.name AS groupName,(SELECT body FROM messages m WHERE m.chat_id=c.id ORDER BY sent_at DESC LIMIT 1) AS lastMessage,(SELECT sent_at FROM messages m WHERE m.chat_id=c.id ORDER BY sent_at DESC LIMIT 1) AS lastMessageAt FROM chats c LEFT JOIN study_groups g ON g.id=c.group_id JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=? ORDER BY c.created_at DESC`,[req.auth.userId]);res.json({chats:rows});}));
app.post('/api/chats', requireAuth, asyncRoute(async(req,res)=>{const {title,memberIds=[],groupId}=req.body||{};if(!title?.trim())return res.status(400).json({error:'Укажите название чата'});if(!Array.isArray(memberIds)||memberIds.length>1)return res.status(400).json({error:'Для личного чата выберите одного собеседника'});if(!groupId){if(memberIds.length!==1)return res.status(400).json({error:'Выберите конкретного собеседника для личного чата'});const targetId=Number(memberIds[0]);if(!Number.isInteger(targetId)||targetId===Number(req.auth.userId))return res.status(400).json({error:'Некорректный собеседник'});let allowed=false;if(req.auth.role==='teacher'){const [ok]=await pool.execute(`SELECT 1 FROM teaching_assignments ta JOIN student_profiles sp ON sp.group_id=ta.group_id WHERE ta.teacher_id=? AND sp.user_id=? LIMIT 1`,[req.auth.userId,targetId]);allowed=ok.length>0;}else if(req.auth.role==='student'){const [ok]=await pool.execute(`SELECT 1 FROM student_profiles sp JOIN teaching_assignments ta ON ta.group_id=sp.group_id WHERE sp.user_id=? AND ta.teacher_id=? LIMIT 1`,[req.auth.userId,targetId]);allowed=ok.length>0;}else{const [ok]=await pool.execute("SELECT 1 FROM users WHERE id=? AND status='active'",[targetId]);allowed=ok.length>0;}if(!allowed)return res.status(403).json({error:'Можно создавать личный чат только с доступным учебным контактом'});const [existing]=await pool.execute(`SELECT c.id FROM chats c JOIN chat_members a ON a.chat_id=c.id AND a.user_id=? JOIN chat_members b ON b.chat_id=c.id AND b.user_id=? WHERE c.group_id IS NULL AND (SELECT COUNT(*) FROM chat_members cm WHERE cm.chat_id=c.id)=2 LIMIT 1`,[req.auth.userId,targetId]);if(existing.length)return res.json({id:existing[0].id,existing:true});}if(groupId&&req.auth.role==='student'){const [own]=await pool.execute('SELECT group_id FROM student_profiles WHERE user_id=?',[req.auth.userId]);if(!own.length||Number(own[0].group_id)!==Number(groupId))return res.status(403).json({error:'Студент может создавать только чат своей группы'});}if(groupId&&req.auth.role==='teacher'){const [own]=await pool.execute('SELECT id FROM teaching_assignments WHERE teacher_id=? AND group_id=? LIMIT 1',[req.auth.userId,groupId]);if(!own.length)return res.status(403).json({error:'Нет назначения на эту группу'});}const conn=await pool.getConnection();try{await conn.beginTransaction();const [r]=await conn.execute('INSERT INTO chats(chat_type,title,group_id,created_by) VALUES(?,?,?,?)',[groupId?'group':'direct',title.trim(),groupId||null,req.auth.userId]);const ids=new Set([req.auth.userId,...memberIds.map(Number)]);if(groupId){const [members]=await conn.execute('SELECT user_id FROM student_profiles WHERE group_id=?',[groupId]);members.forEach(m=>ids.add(Number(m.user_id)));}for(const id of ids)await conn.execute('INSERT IGNORE INTO chat_members(chat_id,user_id) VALUES(?,?)',[r.insertId,id]);await conn.commit();res.status(201).json({id:r.insertId});}catch(e){await conn.rollback();throw e;}finally{conn.release();}}));
app.get('/api/chats/:id/messages', requireAuth, asyncRoute(async(req,res)=>{const [member]=await pool.execute('SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=?',[req.params.id,req.auth.userId]);if(!member.length)return res.status(403).json({error:'Нет доступа к чату'});const [rows]=await pool.execute('SELECT m.id,m.body,m.sent_at AS sentAt,m.sender_id AS senderId,u.full_name AS senderName FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.chat_id=? ORDER BY m.sent_at ASC LIMIT 500',[req.params.id]);res.json({messages:rows});}));
app.post('/api/chats/:id/messages', requireAuth, asyncRoute(async(req,res)=>{const body=String(req.body?.body||'').trim();if(!body||body.length>5000)return res.status(400).json({error:'Сообщение должно содержать от 1 до 5000 символов'});const [member]=await pool.execute('SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=?',[req.params.id,req.auth.userId]);if(!member.length)return res.status(403).json({error:'Нет доступа к чату'});const [r]=await pool.execute('INSERT INTO messages(chat_id,sender_id,body) VALUES(?,?,?)',[req.params.id,req.auth.userId,body]);const [recipients]=await pool.execute('SELECT user_id FROM chat_members WHERE chat_id=? AND user_id<>?',[req.params.id,req.auth.userId]);for(const x of recipients)await notify(x.user_id,'message','Новое сообщение',body.slice(0,300),`/chats/${req.params.id}`);res.status(201).json({id:r.insertId});}));
app.get('/api/notifications', requireAuth, asyncRoute(async(req,res)=>{const [rows]=await pool.execute('SELECT id,notification_type AS type,title,body,target_url AS targetUrl,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100',[req.auth.userId]);res.json({notifications:rows});}));
app.patch('/api/notifications/:id/read', requireAuth, asyncRoute(async(req,res)=>{await pool.execute('UPDATE notifications SET read_at=NOW() WHERE id=? AND user_id=?',[req.params.id,req.auth.userId]);res.json({message:'Уведомление отмечено прочитанным'});}));
app.patch('/api/notifications/read-all', requireAuth, asyncRoute(async(req,res)=>{await pool.execute('UPDATE notifications SET read_at=NOW() WHERE user_id=? AND read_at IS NULL',[req.auth.userId]);res.json({message:'Уведомления прочитаны'});}));
app.patch('/api/admin/users/:id/status', requireAuth, requireRole('admin'), asyncRoute(async(req,res)=>{const {status}=req.body||{};if(!['active','blocked'].includes(status))return res.status(400).json({error:'Статус должен быть active или blocked'});if(Number(req.params.id)===req.auth.userId&&status==='blocked')return res.status(400).json({error:'Нельзя заблокировать собственную учётную запись'});const [r]=await pool.execute('UPDATE users SET status=? WHERE id=?',[status,req.params.id]);if(!r.affectedRows)return res.status(404).json({error:'Пользователь не найден'});res.json({message:'Статус обновлён'});}));

app.use((err, _req, res, _next) => {
  console.error(err);
  if (err?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Такая запись уже существует.' });
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

app.listen(port, () => console.log(`ННГАСУ API запущен: http://localhost:${port}`));
