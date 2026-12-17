import bcrypt from 'bcryptjs';
import 'dotenv/config';
import { pool } from './db.js';
import { syncAll } from './lib/chats.js';

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
  console.error('Демо-данные запрещены в production. Для создания администратора используйте: npm run create-admin');
  process.exit(1);
}

const demoUsers = [
  { fullName: 'Администратор ННГАСУ', email: 'admin@nngasu.local', password: process.env.SEED_ADMIN_PASSWORD || 'AdminDemo2026!', role: 'admin' },
  { fullName: 'Иванов Иван Иванович', email: 'teacher@nngasu.local', password: process.env.SEED_TEACHER_PASSWORD || 'TeacherDemo2026!', role: 'teacher' },
  { fullName: 'Петров Пётр Петрович', email: 'student@nngasu.local', password: process.env.SEED_STUDENT_PASSWORD || 'StudentDemo2026!', role: 'student' }
];

try {
  for (const demo of demoUsers) {
    const [existing] = await pool.execute('SELECT id FROM users WHERE email=?', [demo.email]);
    const passwordHash = await bcrypt.hash(demo.password, 12);
    let userId;
    if (existing.length) {
      userId = existing[0].id;
      await pool.execute("UPDATE users SET full_name=?,password_hash=?,role=?,status='active',email_verified_at=COALESCE(email_verified_at,NOW()) WHERE id=?", [demo.fullName, passwordHash, demo.role, userId]);
    } else {
      const [result] = await pool.execute("INSERT INTO users (full_name,email,password_hash,role,status,email_verified_at) VALUES (?,?,?,?,'active',NOW())", [demo.fullName, demo.email, passwordHash, demo.role]);
      userId = result.insertId;
    }
    if (demo.role === 'teacher') {
      await pool.execute('INSERT IGNORE INTO teacher_profiles (user_id) VALUES (?)', [userId]);
      await pool.execute("INSERT INTO registration_requests (user_id,status,reason,reviewed_at) VALUES (?,'approved','Демонстрационный аккаунт',NOW()) ON DUPLICATE KEY UPDATE status='approved'", [userId]);
    }
    if (demo.role === 'student') await pool.execute('INSERT IGNORE INTO student_profiles (user_id) VALUES (?)', [userId]);
    console.log(`Создан/обновлён: ${demo.email} (${demo.role})`);
  }
  // Seed a complete, repeatable academic demo dataset so every section can be tested immediately.
  const [[teacherRow]] = await pool.execute("SELECT id FROM users WHERE email='teacher@nngasu.local'");
  const [[studentRow]] = await pool.execute("SELECT id FROM users WHERE email='student@nngasu.local'");
  const [[facultyExisting]] = await pool.execute("SELECT id FROM faculties WHERE name='Факультет информационных технологий'");
  let facultyId = facultyExisting?.id;
  if (!facultyId) { const [r] = await pool.execute("INSERT INTO faculties(name) VALUES('Факультет информационных технологий')"); facultyId = r.insertId; }
  const [[deptExisting]] = await pool.execute("SELECT id FROM departments WHERE faculty_id=? AND name='Кафедра информационных систем'", [facultyId]);
  let departmentId = deptExisting?.id;
  if (!departmentId) { const [r] = await pool.execute("INSERT INTO departments(faculty_id,name) VALUES(?, 'Кафедра информационных систем')", [facultyId]); departmentId = r.insertId; }
  const [[directionExisting]] = await pool.execute("SELECT id FROM study_directions WHERE faculty_id=? AND name='Прикладная информатика'", [facultyId]);
  let directionId = directionExisting?.id;
  if (!directionId) { const [r] = await pool.execute("INSERT INTO study_directions(faculty_id,code,name) VALUES(?, '09.03.03', 'Прикладная информатика')", [facultyId]); directionId = r.insertId; }
  const [[groupExisting]] = await pool.execute("SELECT id FROM study_groups WHERE name='ИСТ-21'");
  let groupId = groupExisting?.id;
  if (!groupId) { const [r] = await pool.execute("INSERT INTO study_groups(direction_id,name,year_of_study) VALUES(?, 'ИСТ-21', 3)", [directionId]); groupId = r.insertId; }
  await pool.execute('UPDATE student_profiles SET faculty_id=?,department_id=?,direction_id=?,group_id=? WHERE user_id=?',[facultyId,departmentId,directionId,groupId,studentRow.id]);
  await pool.execute('UPDATE teacher_profiles SET faculty_id=?,department_id=? WHERE user_id=?',[facultyId,departmentId,teacherRow.id]);
  const [[subjectExisting]] = await pool.execute("SELECT id FROM subjects WHERE department_id=? AND name='Тестирование программного обеспечения'", [departmentId]);
  let subjectId = subjectExisting?.id;
  if (!subjectId) { const [r] = await pool.execute("INSERT INTO subjects(department_id,name,code) VALUES(?, 'Тестирование программного обеспечения', 'QA-301')", [departmentId]); subjectId = r.insertId; }
  const [[assignmentExisting]] = await pool.execute('SELECT id FROM teaching_assignments WHERE teacher_id=? AND subject_id=? AND group_id=? AND academic_year=?',[teacherRow.id,subjectId,groupId,'2026/2027']);
  let assignmentId = assignmentExisting?.id;
  if (!assignmentId) { const [r] = await pool.execute('INSERT INTO teaching_assignments(teacher_id,subject_id,group_id,academic_year) VALUES(?,?,?,?)',[teacherRow.id,subjectId,groupId,'2026/2027']); assignmentId = r.insertId; }
  const [[scheduleExisting]] = await pool.execute("SELECT id FROM schedule_entries WHERE subject_id=? AND teacher_id=? AND group_id=? AND weekday=1 AND starts_at='09:00:00'",[subjectId,teacherRow.id,groupId]);
  if (!scheduleExisting) await pool.execute("INSERT INTO schedule_entries(subject_id,teacher_id,group_id,weekday,week_type,starts_at,ends_at,room) VALUES(?,?,?,1,'both','09:00','10:30','А-301')",[subjectId,teacherRow.id,groupId]);
  const [[homeworkExisting]] = await pool.execute("SELECT id FROM homework WHERE assignment_id=? AND title='Составить тест-кейсы для формы входа'",[assignmentId]);
  if (!homeworkExisting) await pool.execute("INSERT INTO homework(assignment_id,title,description,deadline_at,created_by) VALUES(?, 'Составить тест-кейсы для формы входа', 'Подготовьте позитивные и негативные проверки авторизации. Укажите предусловия, шаги и ожидаемый результат.', DATE_ADD(NOW(), INTERVAL 7 DAY), ?)",[assignmentId,teacherRow.id]);
  await syncAll(teacherRow.id);
  const [[chat]] = await pool.execute("SELECT id FROM chats WHERE chat_type='group' AND group_id=?",[groupId]);
  const [[messageExisting]] = await pool.execute('SELECT id FROM messages WHERE chat_id=? LIMIT 1',[chat.id]);
  if (!messageExisting) await pool.execute("INSERT INTO messages(chat_id,sender_id,body) VALUES(?,?,'Добро пожаловать в учебный чат группы ИСТ-21!')",[chat.id,teacherRow.id]);

  console.log('Демонстрационные аккаунты и учебные данные готовы.');
} catch (error) {
  console.error('Не удалось создать демонстрационные аккаунты. Проверьте схему и server/.env.', error.message);
  process.exitCode = 1;
} finally { await pool.end(); }
