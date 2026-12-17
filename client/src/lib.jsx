import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export const API = import.meta.env.VITE_API_URL || '/api';

export async function request(path, options = {}) {
  const { body, headers, ...rest } = options;
  const r = await fetch(`${API}${path}`, {
    credentials: 'include',
    ...rest,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || `Ошибка запроса (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return data;
}

export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

/** Загрузка данных с перезагрузкой и необязательным опросом сервера. */
export function useLoad(loader, deps = [], interval = 0) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  const ref = useRef(loader);
  ref.current = loader;
  const reload = useCallback(async (silent = false) => {
    if (!silent) setState((s) => ({ ...s, loading: true }));
    try { setState({ loading: false, data: await ref.current(), error: '' }); }
    catch (e) { setState((s) => ({ loading: false, data: s.data, error: e.message })); }
  }, []);
  useEffect(() => { reload(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!interval) return undefined;
    const t = setInterval(() => { if (!document.hidden) reload(true); }, interval);
    return () => clearInterval(t);
  }, [interval, reload]);
  return { ...state, reload };
}

export function useOnRefresh(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const h = () => ref.current();
    window.addEventListener('nngasu:refresh', h);
    return () => window.removeEventListener('nngasu:refresh', h);
  }, []);
}

export const roleNames = { admin: 'Администратор', teacher: 'Преподаватель', student: 'Студент' };
export const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
export const lessonTypeNames = { lecture: 'Лекция', practice: 'Практика', lab: 'Лабораторная' };
export const weekTypeNames = { odd: 'Верхняя', even: 'Нижняя', both: 'Каждую неделю' };
export const gradeOptions = [['5', '5'], ['4', '4'], ['3', '3'], ['2', '2'], ['pass', 'Зачёт'], ['fail', 'Незачёт']];
export const gradeText = (v) => ({ pass: 'Зачёт', fail: 'Незачёт' }[v] || v || '—');
export const userStatusNames = { active: 'Активен', blocked: 'Заблокирован', pending: 'Ожидает', rejected: 'Отклонён' };

export const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const fmtDate = (v) => (v ? new Date(String(v).length === 10 ? `${v}T00:00:00` : v).toLocaleDateString('ru-RU') : '—');
export const toLocalInput = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
export const isoDate = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/** Верхняя (odd) / нижняя (even) неделя: отсчёт от недели, содержащей 1 сентября учебного года (как на сервере). */
export function weekTypeForDate(date) {
  const [y, m, day] = (typeof date === 'string' ? date : isoDate(date)).split('-').map(Number);
  const d = Date.UTC(y, m - 1, day);
  const startYear = m - 1 >= 8 ? y : y - 1;
  const sept1 = new Date(Date.UTC(startYear, 8, 1));
  const monday = Date.UTC(startYear, 8, 1 - ((sept1.getUTCDay() + 6) % 7));
  return Math.floor((d - monday) / (7 * 86400000)) % 2 === 0 ? 'odd' : 'even';
}

/** Ближайшие занятия начиная с текущего момента с учётом верхней/нижней недели. */
export function upcomingLessons(schedule, count = 6, from = new Date()) {
  const out = [];
  for (let i = 0; i < 28 && out.length < count * 3; i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    const date = isoDate(d), wd = ((d.getDay() + 6) % 7) + 1, wt = weekTypeForDate(date);
    for (const e of schedule) {
      if (Number(e.weekday) !== wd || !(e.weekType === 'both' || e.weekType === wt)) continue;
      if ((e.validFrom && e.validFrom > date) || (e.validUntil && e.validUntil < date)) continue;
      const end = new Date(`${date}T${e.endsAt}:00`);
      if (end < from) continue;
      out.push({ ...e, date, start: new Date(`${date}T${e.startsAt}:00`) });
    }
  }
  return out.sort((a, b) => a.start - b.start).slice(0, count);
}

export const readBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error(`Не удалось прочитать файл «${file.name}»`));
  reader.readAsDataURL(file);
});
export const fileSize = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`);
export const ALLOWED_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.rtf,.png,.jpg,.jpeg,.zip';
export const MAX_FILE = 5 * 1024 * 1024;

export const pageForUrl = (url = '') => {
  if (url.startsWith('/chats')) return 'Чаты';
  if (url.startsWith('/grades')) return 'Оценки';
  if (url.startsWith('/homework')) return 'Домашние задания';
  if (url.startsWith('/schedule')) return 'Расписание';
  return 'Уведомления';
};
