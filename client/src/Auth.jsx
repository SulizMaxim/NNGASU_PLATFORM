import React, { useEffect, useState } from 'react';
import { request, useLoad } from './lib.jsx';
import { Select } from './ui.jsx';
import cube from './nngasu-sign.svg';

const params = new URLSearchParams(window.location.search);
const verifyToken = params.get('verify'), resetToken = params.get('reset');
const clearQuery = () => window.history.replaceState({}, '', window.location.pathname);

const emptyForm = { fullName: '', email: '', password: '', role: 'student', facultyId: '', departmentId: '', directionId: '', groupId: '' };

export default function Auth({ onLogin }) {
  const [mode, setMode] = useState(resetToken ? 'reset' : 'login');
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [loading, setLoading] = useState(false);
  const meta = useLoad(() => request('/public/meta'), []).data || { faculties: [], departments: [], directions: [], groups: [] };
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const go = (m) => { setMode(m); setError(''); setNotice(''); };

  useEffect(() => {
    if (!verifyToken) return;
    request('/auth/verify-email', { method: 'POST', body: { token: verifyToken } })
      .then((r) => setNotice(r.message)).catch((e) => setError(e.message)).finally(clearQuery);
  }, []);

  async function submit(e) {
    e.preventDefault();
    setError(''); setNotice(''); setLoading(true);
    try {
      if (mode === 'login') onLogin((await request('/auth/login', { method: 'POST', body: form })).user);
      else if (mode === 'register') { const r = await request('/auth/register', { method: 'POST', body: form }); setNotice(r.message); setMode('login'); setForm({ ...emptyForm, email: form.email }); }
      else if (mode === 'forgot') setNotice((await request('/auth/forgot-password', { method: 'POST', body: form })).message);
      else if (mode === 'reset') { setNotice((await request('/auth/reset-password', { method: 'POST', body: { token: resetToken, password: form.password } })).message); clearQuery(); setMode('login'); set({ password: '' }); }
    } catch (err) { setError(err.message); } finally { setLoading(false); }
  }

  const student = form.role === 'student';
  const depts = meta.departments.filter((d) => String(d.facultyId) === String(form.facultyId));
  const dirs = meta.directions.filter((d) => String(d.facultyId) === String(form.facultyId));
  const groups = meta.groups.filter((g) => String(g.directionId) === String(form.directionId));
  const titles = { login: ['С возвращением', 'Войдите, чтобы продолжить работу.'], register: ['Создать аккаунт', 'Выберите роль и заполните данные для регистрации.'], forgot: ['Восстановление пароля', 'Укажите почту — мы отправим ссылку для смены пароля.'], reset: ['Новый пароль', 'Задайте новый пароль (не менее 10 символов).'] }[mode];

  return (
    <div className="auth-page">
      <div className="auth-aside">
        <div className="brand"><img className="brand-cube" src={cube} alt="" /><div><strong>ННГАСУ</strong><span>Учебная платформа</span></div></div>
        <div className="aside-content">
          <span className="eyebrow">ЦИФРОВАЯ УЧЕБНАЯ СРЕДА</span>
          <h1>Всё для учёбы<br />в одном месте.</h1>
          <p>Расписание, домашние задания, оценки и общение с преподавателями — в едином личном кабинете.</p>
        </div>
        <div className="aside-footer">ННГАСУ · Учебный кабинет</div>
      </div>
      <main className="auth-main">
        <div className="auth-card">
          <span className="eyebrow">ЛИЧНЫЙ КАБИНЕТ</span>
          <h2>{titles[0]}</h2>
          <p className="muted">{titles[1]}</p>
          {error && <div className="alert error">{error}</div>}
          {notice && <div className="alert success">{notice}</div>}
          <form onSubmit={submit} className="auth-form">
            {mode === 'register' && (
              <>
                <div className="role-switch">
                  {[['student', 'Я студент'], ['teacher', 'Я преподаватель']].map(([v, t]) => (
                    <button type="button" key={v} className={form.role === v ? 'active' : ''} onClick={() => set({ role: v, directionId: '', groupId: '' })}>{t}</button>
                  ))}
                </div>
                <label>ФИО<input required placeholder="Иванов Иван Иванович" value={form.fullName} onChange={(e) => set({ fullName: e.target.value })} /></label>
              </>
            )}
            {mode !== 'reset' && <label>Электронная почта<input type="email" required value={form.email} onChange={(e) => set({ email: e.target.value })} /></label>}
            {mode !== 'forgot' && <label>{mode === 'reset' ? 'Новый пароль' : 'Пароль'}<input type="password" required minLength={mode === 'login' ? 1 : 10} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={(e) => set({ password: e.target.value })} /></label>}
            {mode === 'register' && (
              <>
                <Select label="Факультет" required value={form.facultyId} placeholder="Выберите факультет" options={meta.faculties.map((f) => [f.id, f.name])} onChange={(v) => set({ facultyId: v, departmentId: '', directionId: '', groupId: '' })} />
                <Select label="Кафедра" required value={form.departmentId} placeholder="Выберите кафедру" disabled={!form.facultyId} options={depts.map((d) => [d.id, d.name])} onChange={(v) => set({ departmentId: v })} />
                {student && <Select label="Направление подготовки" required value={form.directionId} placeholder="Выберите направление" disabled={!form.facultyId} options={dirs.map((d) => [d.id, `${d.code ? d.code + ' ' : ''}${d.name}`])} onChange={(v) => set({ directionId: v, groupId: '' })} />}
                {student && <Select label="Учебная группа" required value={form.groupId} placeholder="Выберите группу" disabled={!form.directionId} options={groups.map((g) => [g.id, g.name])} onChange={(v) => set({ groupId: v })} />}
                {!meta.faculties.length && <div className="muted">Учебная структура ещё не заполнена администратором — регистрация пока недоступна.</div>}
                {!student && <div className="muted">Заявка преподавателя будет рассмотрена администратором.</div>}
              </>
            )}
            <button className="primary-btn" disabled={loading}>{loading ? 'Подождите…' : { login: 'Войти в кабинет', register: 'Зарегистрироваться', forgot: 'Отправить ссылку', reset: 'Сохранить пароль' }[mode]}</button>
          </form>
          <div className="switch-auth">
            {mode === 'login' && <><button onClick={() => go('forgot')}>Забыли пароль?</button><br />Впервые на платформе? <button onClick={() => go('register')}>Регистрация</button></>}
            {mode !== 'login' && <button onClick={() => go('login')}>Вернуться ко входу</button>}
          </div>
          {import.meta.env.DEV && (
            <div className="demo-box">
              <strong>Демо-доступ (только режим разработки)</strong>
              <span>admin@nngasu.local · AdminDemo2026!</span>
              <span>teacher@nngasu.local · TeacherDemo2026!</span>
              <span>student@nngasu.local · StudentDemo2026!</span>
              <small>Требуется запущенный сервер, MySQL и команда npm run seed.</small>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
