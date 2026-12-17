import React from 'react';
import { CalendarDays, ClipboardList, MessageCircle, Bell } from 'lucide-react';
import { request, useApp, useLoad, useOnRefresh, roleNames, weekdays, fmtDateTime, fmtDate, lessonTypeNames, upcomingLessons, weekTypeForDate, isoDate } from '../lib.jsx';
import { Panel, Badge, Loading } from '../ui.jsx';

export default function Home() {
  const { user, setPage } = useApp();
  const sch = useLoad(() => request('/schedule'), []);
  const hw = useLoad(() => request('/homework'), []);
  const notes = useLoad(() => request('/notifications'), []);
  const chats = useLoad(() => request('/chats'), []);
  useOnRefresh(() => { sch.reload(true); hw.reload(true); notes.reload(true); chats.reload(true); });

  const schedule = sch.data?.schedule || [];
  const lessons = upcomingLessons(schedule, 6);
  const now = new Date();
  const open = (hw.data?.homework || []).filter((h) => new Date(h.deadlineAt) > now && (user.role !== 'student' || !h.submissionId || h.resubmissionAllowed));
  const todayType = weekTypeForDate(isoDate(now));
  const dayLabel = (d) => (d === isoDate(now) ? 'Сегодня' : d === isoDate(new Date(now.getTime() + 86400000)) ? 'Завтра' : `${weekdays[(new Date(`${d}T00:00:00`).getDay() + 6) % 7]}, ${fmtDate(d)}`);

  const stats = [
    ['Моя роль', roleNames[user.role], user.role === 'student' && !user.groupId ? 'Группа не назначена — обратитесь к администратору' : user.groupName ? `Группа ${user.groupName}` : 'Доступ контролируется сервером', null],
    [user.role === 'student' ? 'Заданий к сдаче' : 'Активных заданий', open.length, 'Срок сдачи ещё не истёк', 'Домашние задания'],
    ['Новые уведомления', notes.data?.unread ?? '—', 'Непрочитанные', 'Уведомления'],
    ['Непрочитанные сообщения', chats.data?.unreadTotal ?? '—', 'В чатах', 'Чаты']
  ];

  return (
    <>
      <section className="stats-grid">
        {stats.map(([title, value, foot, target]) => (
          <div key={title} className={`stat-card ${target ? 'clickable' : ''}`} onClick={() => target && setPage(target)}>
            <div className="stat-top"><span>{title}</span></div>
            <strong className="stat-value">{value}</strong>
            <span className="stat-foot">{foot}</span>
          </div>
        ))}
      </section>
      <div className="bottom-grid">
        <Panel title="Ближайшие занятия" desc={`Сейчас ${todayType === 'odd' ? 'верхняя' : 'нижняя'} неделя`} actions={<button className="text-btn" onClick={() => setPage('Расписание')}><CalendarDays size={14} /> Всё расписание</button>}>
          <Loading loading={sch.loading && !sch.data} error={sch.error} />
          {!sch.loading && !lessons.length && <div className="empty-state"><strong>Ближайших занятий нет</strong><span>{user.role === 'student' && !user.groupId ? 'Группа не назначена: выберите её в разделе «Расписание».' : 'Расписание пока не заполнено.'}</span></div>}
          <div className="upcoming">
            {lessons.map((l) => (
              <div key={`${l.id}-${l.date}`} className="item">
                <div><strong>{l.subjectName}</strong><div className="muted">{dayLabel(l.date)} · {l.startsAt}–{l.endsAt} · {l.room || 'ауд. не указана'}</div></div>
                <div className="muted">{lessonTypeNames[l.lessonType]} · {user.role === 'student' ? l.teacherName : l.groupName}</div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Ближайшие дедлайны" actions={<button className="text-btn" onClick={() => setPage('Домашние задания')}><ClipboardList size={14} /> Все задания</button>}>
          <Loading loading={hw.loading && !hw.data} error={hw.error} />
          {!hw.loading && !open.length && <div className="empty-state"><strong>Активных заданий нет</strong></div>}
          <div className="upcoming">
            {open.slice(0, 5).map((h) => (
              <div key={h.id} className="item">
                <div><strong>{h.title}</strong><div className="muted">{h.subjectName} · до {fmtDateTime(h.deadlineAt)}</div></div>
                {user.role === 'student' ? (h.submissionId ? <Badge tone="blue">Сдано</Badge> : <Badge tone="amber">Не сдано</Badge>) : <Badge>{h.submissionsCount}/{h.studentsCount} сдали</Badge>}
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <div className="quick-grid" style={{ marginTop: 20 }}>
        {[['Чаты', MessageCircle], ['Уведомления', Bell]].map(([label, Icon]) => (
          <button key={label} className="quick-card" onClick={() => setPage(label)}>
            <div className="quick-icon"><Icon size={21} /></div>
            <div className="quick-copy"><strong>{label}</strong><span>Открыть раздел</span></div>
          </button>
        ))}
      </div>
    </>
  );
}
