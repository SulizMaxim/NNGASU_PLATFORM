import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutDashboard, CalendarDays, ClipboardList, CheckCheck, MessageCircle, UserRound, ShieldCheck, LogOut, Bell, Menu, RefreshCw, Sun, Moon } from 'lucide-react';
import cube from './nngasu-sign.svg';
import './styles.css';
import './extra.css';
import { AppContext, request, roleNames, useLoad } from './lib.jsx';
import Auth from './Auth.jsx';
import Home from './pages/Home.jsx';
import Schedule from './pages/Schedule.jsx';
import Homework from './pages/Homework.jsx';
import Grades from './pages/Grades.jsx';
import Chats from './pages/Chats.jsx';
import Notifications from './pages/Notifications.jsx';
import Admin from './pages/Admin.jsx';
import Profile from './pages/Profile.jsx';

const NAV = [
  { label: 'Главная', icon: LayoutDashboard },
  { label: 'Расписание', icon: CalendarDays },
  { label: 'Домашние задания', icon: ClipboardList },
  { label: 'Оценки', icon: CheckCheck },
  { label: 'Чаты', icon: MessageCircle },
  { label: 'Уведомления', icon: Bell },
  { label: 'Профиль', icon: UserRound }
];
const blankMeta = { faculties: [], departments: [], directions: [], groups: [], subjects: [], teachers: [], assignments: [] };

export default function App() {
  const [user, setUser] = useState(undefined);
  const [page, setPageState] = useState(() => sessionStorage.getItem('nngasu.page') || 'Главная');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('nngasu.theme', next);
    setTheme(next);
  };
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [openChatId, setOpenChatId] = useState(null);
  const mainRef = useRef(null);

  const setPage = useCallback((p) => { sessionStorage.setItem('nngasu.page', p); setPageState(p); setError(''); setNotice(''); setSidebarOpen(false); }, []);
  useEffect(() => { request('/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);

  const meta = useLoad(() => (user ? request('/meta') : Promise.resolve(blankMeta)), [user?.id]);
  const unreadNotes = useLoad(() => (user ? request('/notifications') : Promise.resolve({ unread: 0 })), [user?.id], 30000);
  const chatState = useLoad(() => (user ? request('/chats') : Promise.resolve({ unreadTotal: 0 })), [user?.id], 15000);

  useEffect(() => { if (error || notice) mainRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [error, notice]);

  const act = useCallback(async (fn, success) => {
    setError(''); setNotice('');
    try {
      const r = await fn();
      if (success) setNotice(success);
      return r ?? true;
    } catch (e) {
      if (e.status === 401) { setUser(null); return false; }
      setError(e.message);
      return false;
    }
  }, []);

  async function logout() {
    try { await request('/auth/logout', { method: 'POST' }); } finally { setUser(null); setPage('Главная'); }
  }

  if (user === undefined) return <div className="loading-screen">Загрузка…</div>;
  if (!user) return <Auth onLogin={(u) => { setUser(u); setPage('Главная'); }} />;

  const ctx = {
    user, meta: meta.data || blankMeta, reloadMeta: meta.reload, act, setPage, setError, setNotice, openChatId, setOpenChatId,
    refreshBadges: () => { unreadNotes.reload(true); chatState.reload(true); }
  };
  const badges = { Уведомления: unreadNotes.data?.unread || 0, Чаты: chatState.data?.unreadTotal || 0 };
  const items = [...NAV];
  if (user.role === 'admin') items.splice(1, 0, { label: 'Администрирование', icon: ShieldCheck });
  const initials = user.fullName.split(' ').map((x) => x[0]).slice(0, 2).join('');
  const greetName = user.fullName.split(' ')[1] || user.fullName;

  const views = {
    Главная: <Home />, Расписание: <Schedule />, 'Домашние задания': <Homework />, Оценки: <Grades />, Чаты: <Chats />,
    Уведомления: <Notifications />, Профиль: <Profile />, Администрирование: user.role === 'admin' ? <Admin /> : null
  };

  return (
    <AppContext.Provider value={ctx}>
      <div className="app-shell">
        <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
          <div className="brand sidebar-brand"><img className="brand-cube" src={cube} alt="" /><div><strong>ННГАСУ</strong><span>Учебная платформа</span></div></div>
          <div className="sidebar-label">МЕНЮ</div>
          <nav>
            {items.map((it) => (
              <button key={it.label} className={`nav-item ${page === it.label ? 'selected' : ''}`} onClick={() => setPage(it.label)}>
                <it.icon size={19} /><span>{it.label}</span>
                {badges[it.label] > 0 && <span className="count-badge push">{badges[it.label]}</span>}
              </button>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <div className="help-card"><strong>{roleNames[user.role]}</strong><p>{user.fullName}</p></div>
            <button className="nav-item" onClick={logout}><LogOut size={19} /><span>Выйти</span></button>
          </div>
        </aside>
        {sidebarOpen && <button className="scrim" aria-label="Закрыть меню" onClick={() => setSidebarOpen(false)} />}
        <main className="main-area">
          <header className="topbar">
            <button className="icon-btn mobile-menu" onClick={() => setSidebarOpen(!sidebarOpen)}><Menu size={20} /></button>
            <div className="breadcrumbs">Учебный кабинет　›　<strong>{page}</strong></div>
            <div className="top-actions">
              <button className="icon-btn theme-btn" title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'} onClick={toggleTheme}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
              <button className="icon-btn" title="Обновить данные" onClick={() => { meta.reload(true); ctx.refreshBadges(); window.dispatchEvent(new Event('nngasu:refresh')); }}><RefreshCw size={18} /></button>
              <div className="user-chip"><div className="avatar">{initials}</div><div className="user-chip-text"><strong>{user.fullName}</strong><span>{roleNames[user.role]}</span></div></div>
            </div>
          </header>
          <div className="page-content">
            <div ref={mainRef} className="welcome-row">
              <div>
                <span className="eyebrow">{new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()}</span>
                <h1>{page === 'Главная' ? `Здравствуйте, ${greetName}!` : page}</h1>
              </div>
            </div>
            {error && <div className="alert error">{error}</div>}
            {notice && <div className="alert success">{notice}</div>}
            {views[page]}
            <footer className="page-footer"><span>© ННГАСУ · Учебная платформа</span></footer>
          </div>
        </main>
      </div>
    </AppContext.Provider>
  );
}
