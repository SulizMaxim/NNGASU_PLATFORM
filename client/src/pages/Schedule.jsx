import React, { useMemo, useState } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import { request, useApp, useLoad, useOnRefresh, weekdays, lessonTypeNames, weekTypeNames, weekTypeForDate, isoDate } from '../lib.jsx';
import { Panel, Table, Loading, Select } from '../ui.jsx';

const STANDARD = [['08:00', '09:30'], ['09:45', '11:15'], ['11:30', '13:00'], ['13:45', '15:15'], ['15:30', '17:00'], ['17:15', '18:45']];
const DAYS = weekdays.slice(0, 6);
const GROUP_KEY = 'nngasu.scheduleGroup';

export default function Schedule() {
  const { user, meta, act } = useApp();
  const canEdit = user.role === 'admin' || user.role === 'teacher';
  const [groupId, setGroupIdState] = useState(() => localStorage.getItem(`${GROUP_KEY}.${user.id}`) ?? (user.role === 'student' ? String(user.groupId || '') : ''));
  const [weekType, setWeekType] = useState(() => weekTypeForDate(isoDate(new Date())));
  const [draft, setDraft] = useState(null);
  const [dragged, setDragged] = useState(null);

  const setGroupId = (v) => { localStorage.setItem(`${GROUP_KEY}.${user.id}`, v); setGroupIdState(v); };
  const { data, loading, error, reload } = useLoad(() => request(`/schedule${groupId ? `?groupId=${groupId}` : ''}`), [groupId]);
  useOnRefresh(() => reload(true));

  const all = data?.schedule || [];
  const shown = all.filter((x) => x.weekType === 'both' || x.weekType === weekType);
  const rows = useMemo(() => {
    const map = new Map(STANDARD.map(([s, e]) => [s, e]));
    for (const l of all) if (!map.has(l.startsAt)) map.set(l.startsAt, l.endsAt);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [all]);
  const assignments = (meta.assignments || []).filter((a) => (user.role === 'admin' || Number(a.teacherId) === Number(user.id)) && (!groupId || String(a.groupId) === String(groupId)));
  const studentNoGroup = user.role === 'student' && !groupId;

  const blank = (day, start, end, a) => ({
    id: null, assignmentId: a ? String(a.id) : '', weekday: String(day + 1), weekType: weekType === 'odd' || weekType === 'even' ? weekType : 'both',
    startsAt: start, endsAt: end, room: '', lessonType: 'lecture', validFrom: '', validUntil: ''
  });
  const edit = (l) => {
    const a = (meta.assignments || []).find((x) => x.teacherId === l.teacherId && x.subjectId === l.subjectId && x.groupId === l.groupId);
    setDraft({ id: l.id, assignmentId: a ? String(a.id) : '', weekday: String(l.weekday), weekType: l.weekType, startsAt: l.startsAt, endsAt: l.endsAt, room: l.room || '', lessonType: l.lessonType, validFrom: l.validFrom || '', validUntil: l.validUntil || '' });
  };
  const remove = (l) => window.confirm(`Удалить занятие «${l.subjectName}»?`) && act(() => request(`/schedule/${l.id}`, { method: 'DELETE' }), 'Занятие удалено').then((ok) => { if (ok) { setDraft(null); reload(true); } });

  async function save(e) {
    e.preventDefault();
    const a = (meta.assignments || []).find((x) => String(x.id) === draft.assignmentId);
    if (!a) return;
    const body = { subjectId: a.subjectId, groupId: a.groupId, teacherId: a.teacherId, weekday: Number(draft.weekday), weekType: draft.weekType, startsAt: draft.startsAt, endsAt: draft.endsAt, room: draft.room, lessonType: draft.lessonType, validFrom: draft.validFrom || null, validUntil: draft.validUntil || null };
    const ok = await act(() => request(draft.id ? `/schedule/${draft.id}` : '/schedule', { method: draft.id ? 'PUT' : 'POST', body }), draft.id ? 'Занятие обновлено' : 'Занятие добавлено');
    if (ok) { setDraft(null); reload(true); }
  }

  const card = (l) => (
    <div className="scheduled-lesson" key={l.id} onClick={(e) => { e.stopPropagation(); if (canEdit && (user.role === 'admin' || Number(l.teacherId) === Number(user.id))) edit(l); }} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
      <strong>{l.subjectName}</strong>
      <span>{lessonTypeNames[l.lessonType]} · {user.role === 'student' ? l.teacherName : `гр. ${l.groupName}`}</span>
      <span>{l.room ? `ауд. ${l.room}` : 'Аудитория не задана'}{l.weekType === 'both' ? '' : ` · ${weekTypeNames[l.weekType]}`}</span>
      {canEdit && (user.role === 'admin' || Number(l.teacherId) === Number(user.id)) && (
        <div className="schedule-card-actions"><button type="button" onClick={(e) => { e.stopPropagation(); edit(l); }}>Изменить</button><button type="button" className="danger" onClick={(e) => { e.stopPropagation(); remove(l); }}>Удалить</button></div>
      )}
    </div>
  );

  const dropOn = (e, day, start, end) => {
    e.preventDefault();
    const a = assignments.find((x) => String(x.id) === e.dataTransfer.getData('text/plain')) || dragged;
    if (canEdit && a) setDraft(blank(day, start, end, a));
  };

  return (
    <div className="schedule-planner">
      <Panel title={canEdit ? 'Конструктор расписания' : 'Расписание занятий'} desc={canEdit ? 'Перетащите назначение (дисциплина + группа) в нужную ячейку или нажмите «+». Клик по занятию открывает редактирование.' : 'Выберите неделю. По умолчанию показано расписание вашей группы; можно выбрать любую другую.'}>
        <div className="schedule-controls">
          <Select label="Группа" value={groupId} onChange={setGroupId} placeholder={user.role === 'student' ? 'Выберите группу' : 'Все группы'} options={(meta.groups || []).map((g) => [g.id, g.name])} />
          <Select label="Неделя" value={weekType} onChange={setWeekType} options={[['odd', 'Верхняя (нечётная)'], ['even', 'Нижняя (чётная)']]} />
          <div className="muted" style={{ alignSelf: 'end' }}>Сейчас идёт {weekTypeForDate(isoDate(new Date())) === 'odd' ? 'верхняя' : 'нижняя'} неделя</div>
        </div>
        <Loading loading={loading && !data} error={error} />
        {studentNoGroup && <div className="alert error" style={{ margin: 19 }}>Группа не назначена. Выберите группу в списке выше или обратитесь к администратору.</div>}
        <div className="schedule-workspace">
          {canEdit && (
            <aside className="subject-palette">
              <h4>Назначения</h4>
              <p>{assignments.length ? 'Дисциплина + группа + преподаватель.' : 'Нет доступных назначений. Администратор создаёт их в разделе «Администрирование → Учебная структура».'}</p>
              {assignments.map((a) => (
                <button key={a.id} className="subject-chip" draggable onDragStart={(e) => { setDragged(a); e.dataTransfer.setData('text/plain', String(a.id)); }} onClick={() => setDraft(blank(0, STANDARD[0][0], STANDARD[0][1], a))}>
                  <BookOpen size={15} /><span>{a.subjectName} — {a.groupName}{user.role === 'admin' ? ` (${a.teacherName})` : ''}</span>
                </button>
              ))}
            </aside>
          )}
          <div className="week-board-wrap">
            <div className="week-board">
              <div className="week-corner">Время</div>
              {DAYS.map((d) => <div className="week-day-head" key={d}>{d}</div>)}
              {rows.map(([start, end]) => (
                <React.Fragment key={start}>
                  <div className="week-time">{start}<br /><small>{end}</small></div>
                  {DAYS.map((_, di) => {
                    const entries = shown.filter((x) => Number(x.weekday) === di + 1 && x.startsAt === start);
                    return (
                      <div key={`${start}-${di}`} className="week-cell" onDragOver={(e) => canEdit && e.preventDefault()} onDrop={(e) => dropOn(e, di, start, end)}>
                        {entries.map(card)}
                        {canEdit && !entries.length && <button type="button" className="slot-add" onClick={() => setDraft(blank(di, start, end, dragged))}>＋</button>}
                      </div>
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
        {draft && (
          <form className="schedule-editor" onSubmit={save}>
            <div className="editor-title"><h4>{draft.id ? 'Изменение занятия' : 'Новое занятие'}</h4><button type="button" className="icon-btn" onClick={() => setDraft(null)}>×</button></div>
            <Select label="Назначение (дисциплина — группа)" required value={draft.assignmentId} placeholder="Выберите" onChange={(v) => setDraft({ ...draft, assignmentId: v })}
              options={(meta.assignments || []).filter((a) => user.role === 'admin' || Number(a.teacherId) === Number(user.id)).map((a) => [a.id, `${a.subjectName} — ${a.groupName}${user.role === 'admin' ? ` (${a.teacherName})` : ''}`])} />
            <Select label="Вид занятия" value={draft.lessonType} onChange={(v) => setDraft({ ...draft, lessonType: v })} options={Object.entries(lessonTypeNames)} />
            <Select label="День" value={draft.weekday} onChange={(v) => setDraft({ ...draft, weekday: v })} options={weekdays.map((d, i) => [i + 1, d])} />
            <Select label="Неделя" value={draft.weekType} onChange={(v) => setDraft({ ...draft, weekType: v })} options={[['odd', 'Верхняя (нечётная)'], ['even', 'Нижняя (чётная)'], ['both', 'Каждую неделю']]} />
            <label>Начало<input type="time" required value={draft.startsAt} onChange={(e) => setDraft({ ...draft, startsAt: e.target.value })} /></label>
            <label>Окончание<input type="time" required value={draft.endsAt} onChange={(e) => setDraft({ ...draft, endsAt: e.target.value })} /></label>
            <label>Аудитория<input value={draft.room} placeholder="Например, А-301" onChange={(e) => setDraft({ ...draft, room: e.target.value })} /></label>
            <label>Действует с<input type="date" value={draft.validFrom} onChange={(e) => setDraft({ ...draft, validFrom: e.target.value })} /></label>
            <label>Действует по<input type="date" value={draft.validUntil} onChange={(e) => setDraft({ ...draft, validUntil: e.target.value })} /></label>
            <button className="primary-btn" type="submit"><Plus size={16} /> {draft.id ? 'Сохранить изменения' : 'Сохранить занятие'}</button>
          </form>
        )}
      </Panel>
      <Panel title="Занятия выбранной недели" desc="Список в порядке дней и времени">
        <Table rows={[...shown].sort((a, b) => a.weekday - b.weekday || a.startsAt.localeCompare(b.startsAt))} empty="На выбранной неделе занятий нет" cols={[
          { label: 'День', render: (r) => weekdays[Number(r.weekday) - 1] },
          { label: 'Время', render: (r) => `${r.startsAt}–${r.endsAt}` },
          { label: 'Дисциплина', key: 'subjectName' },
          { label: 'Тип', render: (r) => lessonTypeNames[r.lessonType] },
          { label: 'Преподаватель', key: 'teacherName' },
          { label: 'Группа', key: 'groupName' },
          { label: 'Аудитория', key: 'room' },
          { label: 'Неделя', render: (r) => weekTypeNames[r.weekType] }
        ]} />
      </Panel>
    </div>
  );
}
