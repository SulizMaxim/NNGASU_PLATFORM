import { pool } from '../db.js';
import { fail, intOrNull } from './core.js';

/**
 * Приводит и проверяет учебное размещение: группа -> направление -> факультет, кафедра -> факультет.
 * Недостающие верхние уровни выводятся из нижних. kind: 'student' | 'teacher'.
 */
export async function resolvePlacement(input, kind, { required = true } = {}) {
  let facultyId = intOrNull(input.facultyId), departmentId = intOrNull(input.departmentId);
  let directionId = kind === 'student' ? intOrNull(input.directionId) : null;
  const groupId = kind === 'student' ? intOrNull(input.groupId) : null;

  if (groupId) {
    const [g] = await pool.execute('SELECT id,direction_id FROM study_groups WHERE id=?', [groupId]);
    if (!g.length) fail(400, 'Выбранная учебная группа не найдена');
    if (directionId && g[0].direction_id && directionId !== Number(g[0].direction_id)) fail(400, 'Группа не соответствует выбранному направлению');
    directionId = directionId || (g[0].direction_id ? Number(g[0].direction_id) : null);
  }
  if (directionId) {
    const [d] = await pool.execute('SELECT id,faculty_id FROM study_directions WHERE id=?', [directionId]);
    if (!d.length) fail(400, 'Выбранное направление не найдено');
    if (facultyId && facultyId !== Number(d[0].faculty_id)) fail(400, 'Направление не относится к выбранному факультету');
    facultyId = facultyId || Number(d[0].faculty_id);
  }
  if (departmentId) {
    const [d] = await pool.execute('SELECT id,faculty_id FROM departments WHERE id=?', [departmentId]);
    if (!d.length) fail(400, 'Выбранная кафедра не найдена');
    if (facultyId && facultyId !== Number(d[0].faculty_id)) fail(400, 'Кафедра не относится к выбранному факультету');
    facultyId = facultyId || Number(d[0].faculty_id);
  }
  if (facultyId) {
    const [f] = await pool.execute('SELECT id FROM faculties WHERE id=?', [facultyId]);
    if (!f.length) fail(400, 'Выбранный факультет не найден');
  }
  if (required) {
    if (!facultyId) fail(400, 'Выберите факультет');
    if (!departmentId) fail(400, 'Выберите кафедру');
    if (kind === 'student' && !directionId) fail(400, 'Выберите направление');
    if (kind === 'student' && !groupId) fail(400, 'Выберите учебную группу');
  }
  return { facultyId, departmentId, directionId, groupId };
}
