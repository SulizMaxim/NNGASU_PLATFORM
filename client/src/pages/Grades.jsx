import React, { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { API, request, useApp, useLoad, useOnRefresh, fmtDate, fmtDateTime, gradeText, gradeOptions, fileSize, isoDate } from '../lib.jsx';
import { Panel, Table, Tabs, Badge, Loading, Select } from '../ui.jsx';

function History({ source, refId }) {
  const { data, loading, error } = useLoad(() => request(`/grade-history?source=${source}&refId=${refId}`), [source, refId]);
  return (
    <div className="history">
      <Loading loading={loading} error={error} />
      {(data?.history || []).map((h) => (
        <div key={h.id}>{fmtDateTime(h.changedAt)} · {h.changedBy || 'система'}: {h.oldValue ? `${gradeText(h.oldValue)} → ` : ''}{h.newValue ? gradeText(h.newValue) : 'оценка удалена'}{h.comment ? ` · «${h.comment}»` : ''}</div>
      ))}
      {data && !data.history.length && <div>Изменений не зафиксировано.</div>}
    </div>
  );
}

const avg = (list) => {
  const n = list.map((g) => Number(g.gradeValue)).filter((x) => x >= 2 && x <= 5);
  return n.length ? (n.reduce((a, b) => a + b, 0) / n.length).toFixed(2) : '—';
};

function GradesList({ staff }) {
  const [subject, setSubject] = useState('');
  const [openRow, setOpenRow] = useState(null);
  const { data, loading, error, reload } = useLoad(() => request(`/grades${subject ? `?subjectId=${subject}` : ''}`), [subject]);
  useOnRefresh(() => reload(true));
  const rows = data?.grades || [];
  const subjects = useLoad(async () => { const r = await request('/grades'); return [...new Map(r.grades.map((g) => [g.subjectId, g.subjectName])).entries()]; }, []).data || [];
  const bySubject = useMemo(() => {
    const m = new Map();
    rows.forEach((g) => m.set(g.subjectName, [...(m.get(g.subjectName) || []), g]));
    return [...m.entries()];
  }, [rows]);
  return (
    <Panel title={staff ? 'Все выставленные оценки' : 'Журнал успеваемости'} desc="Оценки за занятия и проверенные домашние работы">
      <div className="toolbar"><Select label="Дисциплина" value={subject} onChange={setSubject} placeholder="Все дисциплины" options={subjects} /></div>
      <Loading loading={loading && !data} error={error} />
      {!staff && bySubject.length > 0 && (
        <div className="toolbar">{bySubject.map(([name, list]) => <Badge key={name} tone="blue">{name}: средний балл {avg(list)} ({list.length})</Badge>)}</div>
      )}
      <Table rows={rows} empty="Оценок пока нет" cols={[
        { label: 'Дата', render: (r) => fmtDate(r.lessonDate) },
        ...(staff ? [{ label: 'Студент', key: 'studentName' }, { label: 'Группа', key: 'groupName' }] : []),
        { label: 'Дисциплина', key: 'subjectName' },
        { label: 'За что', render: (r) => (r.source === 'journal' ? 'Занятие' : `ДЗ: ${r.title}`) },
        { label: 'Оценка', render: (r) => <strong>{gradeText(r.gradeValue)}</strong> },
        { label: 'Преподаватель', key: 'teacherName' },
        { label: 'Комментарий', render: (r) => r.comment || '—' },
        { label: 'История', render: (r) => (
          <>
            <button className="link-btn" onClick={() => setOpenRow(openRow === r.id ? null : r.id)}>{openRow === r.id ? 'Скрыть' : 'Показать'}</button>
            {openRow === r.id && <History source={r.source} refId={r.refId} />}
          </>
        ) }
      ]} />
    </Panel>
  );
}

function Journal() {
  const { user, meta, act } = useApp();
  const mine = (meta.assignments || []).filter((a) => user.role === 'admin' || Number(a.teacherId) === Number(user.id));
  const [assignmentId, setAssignmentId] = useState('');
  const [month, setMonth] = useState(isoDate(new Date()).slice(0, 7));
  const [extra, setExtra] = useState([]), [extraInput, setExtraInput] = useState('');
  const [cell, setCell] = useState(null);
  const [edit, setEdit] = useState({ value: '', comment: '' });
  const today = isoDate(new Date());
  const { data, loading, error, reload } = useLoad(() => (assignmentId ? request(`/journal?assignmentId=${assignmentId}&month=${month}`) : Promise.resolve(null)), [assignmentId, month]);
  useOnRefresh(() => reload(true));

  const grade = (sid, d) => data?.grades.find((g) => g.studentId === sid && g.lessonDate === d);
  const hw = (sid, d) => (data?.homeworkGrades || []).filter((g) => g.studentId === sid && g.lessonDate === d);
  const dates = useMemo(() => {
    if (!data) return [];
    const set = new Set([...data.lessons.map((l) => l.date), ...data.grades.map((g) => g.lessonDate), ...data.homeworkGrades.map((g) => g.lessonDate), ...extra.filter((d) => d.startsWith(month))]);
    return [...set].sort();
  }, [data, extra, month]);
  const lessonDates = new Set((data?.lessons || []).map((l) => l.date));

  const open = (student, d) => { const g = grade(student.id, d); setCell({ student, date: d, grade: g }); setEdit({ value: g?.gradeValue || '5', comment: g?.comment || '' }); };
  async function save(value) {
    const ok = await act(() => request('/journal', { method: 'POST', body: { assignmentId, studentId: cell.student.id, lessonDate: cell.date, gradeValue: value, comment: edit.comment } }), value === null ? 'Оценка удалена' : 'Оценка сохранена');
    if (ok) { setCell(null); reload(true); }
  }
  const addDate = () => { if (extraInput) { setExtra([...new Set([...extra, extraInput])]); if (!extraInput.startsWith(month)) setMonth(extraInput.slice(0, 7)); setExtraInput(''); } };

  return (
    <Panel title="Журнал оценок по календарю" desc="Выберите дисциплину и месяц. Дни занятий по расписанию выделены; можно добавить любую прошедшую дату.">
      <div className="toolbar">
        <Select label="Дисциплина — группа" value={assignmentId} onChange={(v) => { setAssignmentId(v); setCell(null); setExtra([]); }} placeholder="Выберите" options={mine.map((a) => [a.id, `${a.subjectName} — ${a.groupName}${user.role === 'admin' ? ` (${a.teacherName})` : ''}`])} />
        <label>Месяц<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <label>Добавить дату<input type="date" max={today} value={extraInput} onChange={(e) => setExtraInput(e.target.value)} /></label>
        <button className="approve-btn" disabled={!extraInput} onClick={addDate}>Добавить столбец</button>
      </div>
      {!mine.length && <div className="empty-state"><strong>Нет назначений</strong><span>Администратор должен назначить вам дисциплины и группы.</span></div>}
      {assignmentId && <Loading loading={loading && !data} error={error} />}
      {data && (
        <div className="journal-wrap">
          {!data.students.length ? <div className="empty-state"><strong>В группе нет студентов</strong></div> : (
            <table className="journal">
              <thead><tr><th className="sticky">Студент</th>{dates.map((d) => <th key={d} className={lessonDates.has(d) ? 'lesson' : ''} title={lessonDates.has(d) ? 'Занятие по расписанию' : 'Дополнительная дата'}>{d.slice(8)}.{d.slice(5, 7)}</th>)}</tr></thead>
              <tbody>
                {data.students.map((s) => (
                  <tr key={s.id}>
                    <td className="sticky">{s.fullName}</td>
                    {dates.map((d) => {
                      const g = grade(s.id, d), h = hw(s.id, d);
                      return (
                        <td key={d}>
                          <button className={`cell ${cell?.student.id === s.id && cell?.date === d ? 'active' : ''}`} disabled={d > today} onClick={() => open(s, d)}>{g ? gradeText(g.gradeValue) : '+'}</button>
                          {h.map((x, i) => <small key={i} title={x.title}>ДЗ: {gradeText(x.gradeValue)}</small>)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.students.length > 0 && !dates.length && <div className="note">В этом месяце нет дней занятий. Добавьте дату вручную.</div>}
        </div>
      )}
      {cell && (
        <div className="cell-editor">
          <strong>{cell.student.fullName} · {fmtDate(cell.date)}</strong>
          <div className="row">
            <Select label="Оценка" value={edit.value} onChange={(v) => setEdit({ ...edit, value: v })} options={gradeOptions} />
            <label style={{ flex: 1, minWidth: 220 }}>Комментарий<textarea rows={2} value={edit.comment} onChange={(e) => setEdit({ ...edit, comment: e.target.value })} /></label>
          </div>
          <div className="row">
            <button className="primary-btn" style={{ height: 40, padding: '0 16px' }} onClick={() => save(edit.value)}><Check size={14} /> Сохранить</button>
            {cell.grade && <button className="reject-btn" onClick={() => window.confirm('Удалить оценку?') && save(null)}>Удалить оценку</button>}
            <button className="text-btn" onClick={() => setCell(null)}>Закрыть</button>
          </div>
          {cell.grade && <History source="journal" refId={cell.grade.id} />}
        </div>
      )}
    </Panel>
  );
}

function Review() {
  const { act } = useApp();
  const [status, setStatus] = useState('new');
  const [openId, setOpenId] = useState(null);
  const { data, loading, error, reload } = useLoad(() => request('/submissions'), []);
  useOnRefresh(() => reload(true));
  const rows = (data?.submissions || []).filter((s) => (status === 'all' ? true : status === 'new' ? s.status !== 'checked' : s.status === 'checked'));
  return (
    <Panel title="Работы студентов" desc="Просмотр сданных работ, файлов, истории попыток; выставление оценки и комментария">
      <div className="toolbar"><Select label="Показать" value={status} onChange={setStatus} options={[['new', 'Ожидают проверки'], ['checked', 'Проверенные'], ['all', 'Все']]} /></div>
      <Loading loading={loading && !data} error={error} />
      <Table rows={rows} empty="Работ нет" cols={[
        { label: 'Студент', key: 'studentName' },
        { label: 'Группа', key: 'groupName' },
        { label: 'Задание', render: (r) => `${r.homeworkTitle} (${r.subjectName})` },
        { label: 'Сдано', render: (r) => <>{fmtDateTime(r.submittedAt)} {r.isLate ? <Badge tone="amber">с опозданием</Badge> : null}</> },
        { label: 'Попытка', key: 'attemptNumber' },
        { label: 'Статус', render: (r) => (r.status === 'checked' ? <Badge tone="green">Проверено: {gradeText(r.gradeValue)}</Badge> : <Badge tone="blue">На проверке</Badge>) },
        { label: '', render: (r) => <button className="approve-btn" onClick={() => setOpenId(openId === r.id ? null : r.id)}>{openId === r.id ? 'Закрыть' : 'Открыть'}</button> }
      ]} />
      {openId && <ReviewPane key={openId} sub={(data?.submissions || []).find((s) => s.id === openId)} onDone={() => reload(true)} act={act} />}
    </Panel>
  );
}

function ReviewPane({ sub, onDone, act }) {
  const [value, setValue] = useState(sub.gradeValue || '5'), [comment, setComment] = useState(sub.comment || '');
  const attempts = useLoad(() => request(`/submissions/${sub.id}/attempts`), [sub.id]);
  const save = async () => { if (await act(() => request(`/submissions/${sub.id}/grade`, { method: 'POST', body: { gradeValue: value, comment } }), 'Оценка сохранена')) onDone(); };
  const allow = async () => { if (await act(() => request(`/submissions/${sub.id}/allow-resubmit`, { method: 'POST' }), 'Повторная сдача разрешена')) onDone(); };
  return (
    <div className="review">
      <strong>{sub.studentName} · {sub.homeworkTitle}</strong>
      <Loading loading={attempts.loading} error={attempts.error} />
      <div className="attempts">
        {(attempts.data?.attempts || []).map((a) => (
          <div key={a.attemptNumber}>
            <strong>Попытка {a.attemptNumber}</strong> · {fmtDateTime(a.submittedAt)}{a.note ? ` · «${a.note}»` : ''}
            <div>{a.files.length ? a.files.map((f) => <a key={f.id} href={`${API}/submission-files/${f.id}`}>{f.originalName} ({fileSize(f.sizeBytes)})</a>) : <span className="muted">без файлов</span>}</div>
          </div>
        ))}
      </div>
      <div className="row">
        <Select label="Оценка" value={value} onChange={setValue} options={gradeOptions} />
        <label style={{ flex: 1, minWidth: 220 }}>Комментарий преподавателя<textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
      </div>
      <div className="row">
        <button className="primary-btn" style={{ height: 40, padding: '0 16px' }} onClick={save}><Check size={14} /> Сохранить оценку</button>
        {sub.status === 'checked' && !sub.resubmissionAllowed && <button className="text-btn" onClick={allow}>Разрешить повторную сдачу</button>}
      </div>
      {sub.status === 'checked' && <History source="homework" refId={sub.id} />}
    </div>
  );
}

export default function Grades() {
  const { user } = useApp();
  const staff = user.role !== 'student';
  const [tab, setTab] = useState(staff ? 'journal' : 'mine');
  if (!staff) return <GradesList staff={false} />;
  return (
    <>
      <Tabs value={tab} onChange={setTab} tabs={[['journal', 'Журнал по календарю'], ['review', 'Работы студентов'], ['all', 'Все оценки']]} />
      {tab === 'journal' && <Journal />}
      {tab === 'review' && <Review />}
      {tab === 'all' && <GradesList staff />}
    </>
  );
}
