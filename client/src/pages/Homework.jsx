import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { API, request, useApp, useLoad, useOnRefresh, fmtDateTime, fmtDate, gradeText, toLocalInput, readBase64, fileSize, ALLOWED_ACCEPT, MAX_FILE } from '../lib.jsx';
import { Panel, Badge, Loading, Select } from '../ui.jsx';

function studentStatus(h) {
  const overdue = new Date(h.deadlineAt) < new Date();
  if (h.submissionId && h.submissionStatus === 'checked') return h.resubmissionAllowed ? ['amber', 'Повторная сдача разрешена'] : ['green', `Проверено: ${gradeText(h.gradeValue)}`];
  if (h.submissionId) return h.isLate ? ['amber', `Сдано с опозданием (попытка ${h.attemptNumber})`] : ['blue', `Сдано (попытка ${h.attemptNumber})`];
  return overdue ? ['red', 'Просрочено'] : ['gray', 'Не сдано'];
}

function Attempts({ submissionId }) {
  const { data, loading, error } = useLoad(() => request(`/submissions/${submissionId}/attempts`), [submissionId]);
  return (
    <div className="attempts">
      <Loading loading={loading} error={error} />
      {(data?.attempts || []).map((a) => (
        <div key={a.attemptNumber}>
          <strong>Попытка {a.attemptNumber}</strong> · {fmtDateTime(a.submittedAt)}{a.note ? ` · «${a.note}»` : ''}
          <div>{a.files.length ? a.files.map((f) => <a key={f.id} href={`${API}/submission-files/${f.id}`}>{f.originalName} ({fileSize(f.sizeBytes)})</a>) : <span className="muted">без файлов</span>}</div>
        </div>
      ))}
    </div>
  );
}

function SubmitBox({ h, onDone }) {
  const { act } = useApp();
  const [note, setNote] = useState(''), [files, setFiles] = useState([]), [busy, setBusy] = useState(false);
  const pick = (e) => {
    const list = [...e.target.files];
    const bad = list.find((f) => f.size > MAX_FILE);
    if (bad) { window.alert(`Файл «${bad.name}» больше 5 МБ`); e.target.value = ''; return; }
    if (list.length > 5) { window.alert('Можно прикрепить не более 5 файлов'); e.target.value = ''; return; }
    setFiles(list);
  };
  async function submit() {
    setBusy(true);
    const ok = await act(async () => request(`/homework/${h.id}/submit`, { method: 'POST', body: { note, attachments: await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, data: await readBase64(f) }))) } }), h.submissionId ? 'Повторная сдача отправлена' : 'Работа отправлена');
    setBusy(false);
    if (ok) { setNote(''); setFiles([]); onDone(); }
  }
  const locked = h.submissionStatus === 'checked' && !h.resubmissionAllowed;
  if (locked) return <div className="muted">Работа проверена{h.gradeComment ? `. Комментарий преподавателя: «${h.gradeComment}»` : ''}. Для повторной сдачи нужно разрешение преподавателя.</div>;
  return (
    <div className="submit-box">
      <input type="text" placeholder="Комментарий к сдаче" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      <label className="file-pick">Файлы (до 5, по 5 МБ)<input type="file" multiple accept={ALLOWED_ACCEPT} onChange={pick} /></label>
      <button className="approve-btn" disabled={busy || (!note.trim() && !files.length)} onClick={submit}>{busy ? 'Отправка…' : h.submissionId ? 'Сдать повторно' : 'Сдать'}</button>
      {files.length > 0 && <span className="selected-file">{files.map((f) => `${f.name} (${fileSize(f.size)})`).join(', ')}</span>}
    </div>
  );
}

function HomeworkForm({ initial, onClose, onSaved }) {
  const { user, meta, act } = useApp();
  const [v, setV] = useState(initial);
  const mine = (meta.assignments || []).filter((a) => user.role === 'admin' || Number(a.teacherId) === Number(user.id));
  async function save(e) {
    e.preventDefault();
    const body = { assignmentId: v.assignmentId, title: v.title, description: v.description, deadlineAt: new Date(v.deadlineAt).toISOString() };
    const ok = await act(() => request(v.id ? `/homework/${v.id}` : '/homework', { method: v.id ? 'PUT' : 'POST', body }), v.id ? 'Задание обновлено' : 'Задание опубликовано');
    if (ok) onSaved();
  }
  return (
    <form className="form-grid" onSubmit={save}>
      <Select label="Дисциплина — группа" required disabled={!!v.id} value={v.assignmentId} placeholder="Выберите" onChange={(x) => setV({ ...v, assignmentId: x })} options={mine.map((a) => [a.id, `${a.subjectName} — ${a.groupName}${user.role === 'admin' ? ` (${a.teacherName})` : ''}`])} />
      <label>Название<input required maxLength={200} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></label>
      <label>Срок сдачи<input type="datetime-local" required value={v.deadlineAt} onChange={(e) => setV({ ...v, deadlineAt: e.target.value })} /></label>
      <label className="wide">Описание<textarea value={v.description || ''} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
      <div className="form-actions">
        <button className="primary-btn"><Plus size={16} /> {v.id ? 'Сохранить' : 'Опубликовать'}</button>
        <button type="button" className="text-btn" onClick={onClose}>Отмена</button>
      </div>
    </form>
  );
}

export default function Homework() {
  const { user, act } = useApp();
  const staff = user.role !== 'student';
  const { data, loading, error, reload } = useLoad(() => request('/homework'), []);
  useOnRefresh(() => reload(true));
  const [form, setForm] = useState(null);
  const [filter, setFilter] = useState('all'), [subject, setSubject] = useState('');
  const [openAttempts, setOpenAttempts] = useState({});

  const rows = data?.homework || [];
  const subjects = useMemo(() => [...new Map(rows.map((h) => [h.subjectId, h.subjectName])).entries()], [rows]);
  const filtered = rows.filter((h) => {
    if (subject && String(h.subjectId) !== subject) return false;
    if (filter === 'all') return true;
    const overdue = new Date(h.deadlineAt) < new Date();
    if (staff) return filter === 'active' ? !overdue : overdue;
    if (filter === 'todo') return (!h.submissionId && !overdue) || h.resubmissionAllowed;
    if (filter === 'overdue') return !h.submissionId && overdue;
    if (filter === 'submitted') return h.submissionId && h.submissionStatus !== 'checked';
    if (filter === 'checked') return h.submissionStatus === 'checked';
    return true;
  });
  const groups = [...filtered].sort((a, b) => new Date(a.deadlineAt) - new Date(b.deadlineAt)).reduce((m, h) => {
    const key = new Date(h.deadlineAt).toLocaleDateString('sv-SE');
    (m[key] ||= []).push(h);
    return m;
  }, {});

  async function remove(h) {
    if (!window.confirm(`Удалить задание «${h.title}»?`)) return;
    try { await request(`/homework/${h.id}`, { method: 'DELETE' }); reload(true); act(async () => {}, 'Задание удалено'); }
    catch (e) {
      if (e.status === 409 && user.role === 'admin' && window.confirm(`${e.message}\n\nУдалить задание вместе со всеми сданными работами и файлами? Действие необратимо.`)) {
        await act(() => request(`/admin/homework/${h.id}/force`, { method: 'DELETE' }), 'Задание и работы удалены'); reload(true);
      } else await act(async () => { throw e; });
    }
  }

  const filters = staff ? [['all', 'Все'], ['active', 'Активные'], ['overdue', 'Срок истёк']] : [['all', 'Все'], ['todo', 'К сдаче'], ['overdue', 'Просрочено'], ['submitted', 'На проверке'], ['checked', 'Проверено']];
  const blank = { assignmentId: '', title: '', description: '', deadlineAt: '' };

  return (
    <>
      {staff && (
        <Panel title={form?.id ? 'Редактирование задания' : 'Новое домашнее задание'} actions={!form && <button className="primary-btn" style={{ height: 38, padding: '0 14px' }} onClick={() => setForm(blank)}><Plus size={16} /> Создать задание</button>}>
          {form && <HomeworkForm key={form.id || 'new'} initial={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(true); }} />}
          {!form && <div className="note" style={{ paddingTop: 14 }}>Задания публикуются для группы выбранного назначения. Студенты получают уведомление.</div>}
        </Panel>
      )}
      <Panel title="Домашние задания" desc="Сгруппированы по дате срока сдачи">
        <div className="toolbar">
          <Select label="Статус" value={filter} onChange={setFilter} options={filters} />
          <Select label="Дисциплина" value={subject} onChange={setSubject} placeholder="Все дисциплины" options={subjects} />
        </div>
        <Loading loading={loading && !data} error={error} />
        {!loading && !filtered.length && <div className="empty-state"><strong>Заданий нет</strong>{user.role === 'student' && !user.groupId && <span>Вам не назначена учебная группа.</span>}</div>}
        {Object.entries(groups).map(([day, list]) => (
          <div className="date-group" key={day}>
            <h4>{new Date(`${day}T00:00:00`).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}</h4>
            {list.map((h) => {
              const [tone, label] = studentStatus(h);
              const overdue = new Date(h.deadlineAt) < new Date();
              return (
                <div key={h.id} className={`hw-card ${!staff && !h.submissionId && overdue ? 'overdue' : ''}`}>
                  <div className="hw-head">
                    <div><strong>{h.title}</strong><div className="hw-meta"><span>{h.subjectName}</span><span>· гр. {h.groupName}</span><span>· {h.teacherName}</span><span>· до {fmtDateTime(h.deadlineAt)}</span></div></div>
                    {staff ? <Badge tone={overdue ? 'gray' : 'green'}>Сдали {h.submissionsCount} из {h.studentsCount}</Badge> : <Badge tone={tone}>{label}</Badge>}
                  </div>
                  {h.description && <p className="hw-desc">{h.description}</p>}
                  {!staff && <SubmitBox key={`${h.id}-${h.attemptNumber}`} h={h} onDone={() => reload(true)} />}
                  {!staff && h.submissionId && (
                    <div>
                      <button className="link-btn" onClick={() => setOpenAttempts({ ...openAttempts, [h.id]: !openAttempts[h.id] })}>{openAttempts[h.id] ? 'Скрыть историю попыток' : 'История попыток'}</button>
                      {openAttempts[h.id] && <Attempts submissionId={h.submissionId} />}
                    </div>
                  )}
                  {staff && (user.role === 'admin' || Number(h.teacherId) === Number(user.id)) && (
                    <div className="table-actions">
                      <button className="text-btn" onClick={() => { setForm({ id: h.id, assignmentId: String(h.assignmentId), title: h.title, description: h.description || '', deadlineAt: toLocalInput(h.deadlineAt) }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Редактировать</button>
                      <button className="text-btn" onClick={() => remove(h)}>Удалить</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        <div className="note">Опоздавшие сдачи принимаются, но помечаются. Прикрепить можно до 5 файлов по 5 МБ: PDF, Office, TXT, RTF, PNG/JPG, ZIP. Содержимое файлов проверяется сервером.</div>
      </Panel>
    </>
  );
}
