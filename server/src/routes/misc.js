import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { asyncRoute } from '../lib/core.js';

const router = Router();
router.use(requireAuth);

router.get('/meta', asyncRoute(async (_req, res) => {
  const [faculties] = await pool.query('SELECT id,name FROM faculties ORDER BY name');
  const [departments] = await pool.query('SELECT id,faculty_id AS facultyId,name FROM departments ORDER BY name');
  const [directions] = await pool.query('SELECT id,faculty_id AS facultyId,code,name FROM study_directions ORDER BY name');
  const [groups] = await pool.query('SELECT id,direction_id AS directionId,name,year_of_study AS yearOfStudy FROM study_groups ORDER BY name');
  const [subjects] = await pool.query('SELECT id,department_id AS departmentId,name,code FROM subjects ORDER BY name');
  const [teachers] = await pool.query("SELECT u.id,u.full_name AS fullName,tp.department_id AS departmentId FROM users u LEFT JOIN teacher_profiles tp ON tp.user_id=u.id WHERE u.role='teacher' AND u.status='active' ORDER BY u.full_name");
  const [assignments] = await pool.query(`SELECT ta.id,ta.teacher_id AS teacherId,ta.subject_id AS subjectId,ta.group_id AS groupId,ta.academic_year AS academicYear,
    s.name AS subjectName,g.name AS groupName,u.full_name AS teacherName FROM teaching_assignments ta JOIN subjects s ON s.id=ta.subject_id
    JOIN study_groups g ON g.id=ta.group_id JOIN users u ON u.id=ta.teacher_id ORDER BY s.name,g.name`);
  res.json({ faculties, departments, directions, groups, subjects, teachers, assignments });
}));

router.get('/notifications', asyncRoute(async (req, res) => {
  const [rows] = await pool.execute('SELECT id,notification_type AS type,title,body,target_url AS targetUrl,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', [req.auth.userId]);
  const [[{ unread }]] = await pool.execute('SELECT COUNT(*) AS unread FROM notifications WHERE user_id=? AND read_at IS NULL', [req.auth.userId]);
  res.json({ notifications: rows, unread });
}));
router.patch('/notifications/read-all', asyncRoute(async (req, res) => {
  await pool.execute('UPDATE notifications SET read_at=NOW() WHERE user_id=? AND read_at IS NULL', [req.auth.userId]);
  res.json({ message: 'Уведомления прочитаны' });
}));
router.patch('/notifications/:id/read', asyncRoute(async (req, res) => {
  await pool.execute('UPDATE notifications SET read_at=NOW() WHERE id=? AND user_id=?', [req.params.id, req.auth.userId]);
  res.json({ message: 'Уведомление отмечено прочитанным' });
}));

export default router;
