import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { request, useApp, useLoad, useOnRefresh, roleNames, userStatusNames, fmtDateTime } from '../lib.jsx';
import { Panel, Table, Tabs, Badge, Loading, Select } from '../ui.jsx';

export default function Admin() {
  const [tab, setTab] = useState('requests');
  const regs = useLoad(() => request('/admin/registrations'), []);
  const pending = (regs.data?.registrations || []).filter((r) => r.status === 'pending').length;
  return (
    <>
      <Tabs value={tab} onChange={setTab} tabs={[['requests', 'Заявки', pending], ['users', 'Пользователи'], ['structure', 'Учебная структура'], ['audit', 'Журнал действий']]} />
      {tab === 'requests' && <Requests regs={regs} />}
      {tab === 'users' && <Users />}
      {tab === 'structure' && <Structure />}
      {tab === 'audit' && <Audit />}
    </>
  );
}

function Requests({ regs }) {
  const { act } = useApp();
  useOnRefresh(() => regs.reload(true));
  const all = regs.data?.registrations || [];
  const decide = async (r, status) => {
    const reason = status === 'rejected' ? window.prompt('Причина отклонения (необязательно):', '') : '';
    if (reason === null) return;
    if (await act(() => request(`/admin/registrations/${r.id}`, { method: 'PATCH', body: { status, reason } }), status === 'approved' ? 'Заявка подтверждена' : 'Заявка отклонена')) regs.reload(true);
  };
  return (
    <>
      <Panel title="Заявки преподавателей" desc="Преподаватель получает доступ только после подтверждения">
        <Loading loading={regs.loading && !regs.data} error={regs.error} />
        <Table rows={all.filter((r) => r.status === 'pending')} empty="Новых заявок нет" cols={[
          { label: 'ФИО', key: 'fullName' }, { label: 'Почта', key: 'email' },
          { label: 'Факультет', key: 'facultyName' }, { label: 'Кафедра', key: 'departmentName' },
          { label: 'Подана', render: (r) => fmtDateTime(r.createdAt) },
          { label: 'Действия', render: (r) => (
            <div className="table-actions">
              <button className="approve-btn" onClick={() => decide(r, 'approved')}>Подтвердить</button>
              <button className="reject-btn" onClick={() => decide(r, 'rejected')}>Отклонить</button>
            </div>
          ) }
        ]} />
      </Panel>
      <Panel title="Обработанные заявки">
        <Table rows={all.filter((r) => r.status !== 'pending')} empty="Нет обработанных заявок" cols={[
          { label: 'ФИО', key: 'fullName' }, { label: 'Почта', key: 'email' },
          { label: 'Решение', render: (r) => <Badge tone={r.status === 'approved' ? 'green' : 'red'}>{r.status === 'approved' ? 'Подтверждена' : 'Отклонена'}</Badge> },
          { label: 'Комментарий', render: (r) => r.reason || '—' }
        ]} />
      </Panel>
    </>
  );
}

function Users() {
  const { meta, act, user: me } = useApp();
  const { data, loading, error, reload } = useLoad(() => request('/admin/users'), []);
  useOnRefresh(() => reload(true));
  const [q, setQ] = useState(''), [role, setRole] = useState(''), [status, setStatus] = useState(''), [group, setGroup] = useState('');
  const [editing, setEditing] = useState(null);
  const rows = (data?.users || []).filter((u) => (!q || `${u.fullName} ${u.email}`.toLowerCase().includes(q.toLowerCase())) && (!role || u.role === role) && (!status || u.status === status) && (!group || String(u.groupId) === group));
  const set = (patch) => setEditing((e) => ({ ...e, ...patch }));
  const depts = meta.departments.filter((d) => !editing?.facultyId || String(d.facultyId) === String(editing.facultyId));
  const dirs = meta.directions.filter((d) => !editing?.facultyId || String(d.facultyId) === String(editing.facultyId));
  const groups = meta.groups.filter((g) => !editing?.directionId || String(g.directionId) === String(editing.directionId));

  async function save(e) {
    e.preventDefault();
    if (await act(() => request(`/admin/users/${editing.id}`, { method: 'PATCH', body: editing }), 'Данные сохранены')) { setEditing(null); reload(true); }
  }
  const toggle = async (u) => { if (await act(() => request(`/admin/users/${u.id}/status`, { method: 'PATCH', body: { status: u.status === 'blocked' ? 'active' : 'blocked' } }), 'Статус изменён')) reload(true); };

  return (
    <Panel title="Пользователи">
      {editing && (
        <form className="form-grid" onSubmit={save}>
          <h4 className="wide" style={{ margin: 0 }}>Редактирование: {roleNames[editing.role]}</h4>
          <label>ФИО<input required value={editing.fullName || ''} onChange={(e) => set({ fullName: e.target.value })} /></label>
          {editing.role !== 'admin' && <Select label="Факультет" value={editing.facultyId} placeholder="Не выбран" onChange={(v) => set({ facultyId: v, departmentId: '', directionId: '', groupId: '' })} options={meta.faculties.map((x) => [x.id, x.name])} />}
          {editing.role !== 'admin' && <Select label="Кафедра" value={editing.departmentId} placeholder="Не выбрана" onChange={(v) => set({ departmentId: v })} options={depts.map((x) => [x.id, x.name])} />}
          {editing.role === 'student' && <Select label="Направление" value={editing.directionId} placeholder="Не выбрано" onChange={(v) => set({ directionId: v, groupId: '' })} options={dirs.map((x) => [x.id, x.name])} />}
          {editing.role === 'student' && <Select label="Учебная группа" value={editing.groupId} placeholder="Без группы" onChange={(v) => set({ groupId: v })} options={groups.map((x) => [x.id, x.name])} />}
          <div className="form-actions"><button className="primary-btn">Сохранить</button><button type="button" className="text-btn" onClick={() => setEditing(null)}>Отмена</button></div>
        </form>
      )}
      <div className="toolbar">
        <label>Поиск (ФИО, почта)<input value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <Select label="Роль" value={role} onChange={setRole} placeholder="Все" options={Object.entries(roleNames)} />
        <Select label="Статус" value={status} onChange={setStatus} placeholder="Все" options={Object.entries(userStatusNames)} />
        <Select label="Группа" value={group} onChange={setGroup} placeholder="Все" options={meta.groups.map((g) => [g.id, g.name])} />
      </div>
      <Loading loading={loading && !data} error={error} />
      <div className="note" style={{ paddingTop: 10 }}>Найдено: {rows.length}</div>
      <Table rows={rows} empty="Пользователи не найдены" cols={[
        { label: 'ФИО', key: 'fullName' }, { label: 'Почта', key: 'email' },
        { label: 'Роль', render: (r) => roleNames[r.role] },
        { label: 'Кафедра / группа', render: (r) => r.role === 'student' ? `${r.departmentName || '—'} / ${r.groupName || 'без группы'}` : r.departmentName || '—' },
        { label: 'Статус', render: (r) => <Badge tone={r.status === 'active' ? 'green' : r.status === 'blocked' ? 'red' : 'amber'}>{userStatusNames[r.status]}</Badge> },
        { label: 'Действия', render: (r) => (
          <div className="table-actions">
            <button className="text-btn" onClick={() => setEditing({ ...r, facultyId: r.facultyId || '', departmentId: r.departmentId || '', directionId: r.directionId || '', groupId: r.groupId || '' })}>Редактировать</button>
            {r.id !== me.id && ['active', 'blocked'].includes(r.status) && <button className="text-btn" onClick={() => toggle(r)}>{r.status === 'blocked' ? 'Разблокировать' : 'Заблокировать'}</button>}
          </div>
        ) }
      ]} />
    </Panel>
  );
}

const TYPES = {
  faculties: { label: 'Факультеты', one: 'факультет', fields: [['name', 'Название']] },
  departments: { label: 'Кафедры', one: 'кафедру', fields: [['facultyId', 'Факультет', 'faculties'], ['name', 'Название']] },
  directions: { label: 'Направления', one: 'направление', fields: [['facultyId', 'Факультет', 'faculties'], ['code', 'Код', null, false], ['name', 'Название']] },
  groups: { label: 'Группы', one: 'группу', fields: [['directionId', 'Направление', 'directions'], ['name', 'Название'], ['yearOfStudy', 'Курс (1–8)', 'number', false]] },
  subjects: { label: 'Дисциплины', one: 'дисциплину', fields: [['departmentId', 'Кафедра', 'departments', false], ['name', 'Название'], ['code', 'Код', null, false]] },
  assignments: { label: 'Назначения преподавателей', one: 'назначение', fields: [['teacherId', 'Преподаватель', 'teachers'], ['subjectId', 'Дисциплина', 'subjects'], ['groupId', 'Группа', 'groups'], ['academicYear', 'Учебный год', null, false]] }
};

function Structure() {
  const { meta, reloadMeta, act } = useApp();
  const [type, setType] = useState('faculties');
  const [form, setForm] = useState({}), [editId, setEditId] = useState(null), [q, setQ] = useState('');
  const def = TYPES[type];
  const nameOf = (list, id) => (meta[list] || []).find((x) => Number(x.id) === Number(id));
  const label = (list, id) => { const x = nameOf(list, id); return x ? x.name || x.fullName : '—'; };
  const optionsFor = (src) => (meta[src] || []).map((x) => [x.id, x.name || x.fullName]);

  const cols = {
    faculties: [{ label: 'Название', key: 'name' }],
    departments: [{ label: 'Название', key: 'name' }, { label: 'Факультет', render: (r) => label('faculties', r.facultyId) }],
    directions: [{ label: 'Код', key: 'code' }, { label: 'Название', key: 'name' }, { label: 'Факультет', render: (r) => label('faculties', r.facultyId) }],
    groups: [{ label: 'Группа', key: 'name' }, { label: 'Курс', key: 'yearOfStudy' }, { label: 'Направление', render: (r) => label('directions', r.directionId) }],
    subjects: [{ label: 'Дисциплина', key: 'name' }, { label: 'Код', key: 'code' }, { label: 'Кафедра', render: (r) => label('departments', r.departmentId) }],
    assignments: [{ label: 'Преподаватель', key: 'teacherName' }, { label: 'Дисциплина', key: 'subjectName' }, { label: 'Группа', key: 'groupName' }, { label: 'Год', key: 'academicYear' }]
  }[type];
  const rows = (meta[type] || []).filter((r) => !q || JSON.stringify(Object.values(r)).toLowerCase().includes(q.toLowerCase()) || [label('faculties', r.facultyId), label('directions', r.directionId), label('departments', r.departmentId)].join(' ').toLowerCase().includes(q.toLowerCase()));

  const reset = () => { setForm({}); setEditId(null); };
  async function submit(e) {
    e.preventDefault();
    const ok = await act(() => request(editId ? `/admin/structure/${type}/${editId}` : `/admin/structure/${type}`, { method: editId ? 'PUT' : 'POST', body: form }), editId ? 'Запись обновлена' : 'Запись добавлена');
    if (ok) { reset(); reloadMeta(true); }
  }
  const remove = async (r) => { if (window.confirm('Удалить запись?') && (await act(() => request(`/admin/structure/${type}/${r.id}`, { method: 'DELETE' }), 'Запись удалена'))) reloadMeta(true); };

  return (
    <>
      <Panel title="Учебная структура" desc="Создание, изменение и удаление (с проверкой связанных данных)">
        <div className="toolbar">
          <Select label="Раздел" value={type} onChange={(v) => { setType(v); reset(); setQ(''); }} options={Object.entries(TYPES).map(([k, v]) => [k, v.label])} />
          <label>Поиск<input value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
        <form className="form-grid" onSubmit={submit}>
          <h4 className="wide" style={{ margin: 0 }}>{editId ? `Изменить ${def.one}` : `Добавить ${def.one}`}</h4>
          {def.fields.map(([key, title, kind, required = true]) => (kind && kind !== 'number'
            ? <Select key={key} label={title} required={required} value={form[key]} placeholder="Выберите…" onChange={(v) => setForm({ ...form, [key]: v })} options={optionsFor(kind)} />
            : <label key={key}>{title}<input required={required} type={kind === 'number' ? 'number' : 'text'} min={kind === 'number' ? 1 : undefined} max={kind === 'number' ? 8 : undefined} value={form[key] ?? ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>))}
          <div className="form-actions"><button className="primary-btn"><Plus size={16} /> {editId ? 'Сохранить' : 'Добавить'}</button>{editId && <button type="button" className="text-btn" onClick={reset}>Отмена</button>}</div>
        </form>
      </Panel>
      <Panel title={def.label} desc={`Записей: ${rows.length}`}>
        <Table rows={rows} cols={[...cols, { label: 'Действия', render: (r) => (
          <div className="struct-actions">
            <button className="text-btn" onClick={() => { setEditId(r.id); setForm(Object.fromEntries(def.fields.map(([k]) => [k, r[k] ?? '']))); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Изменить</button>
            <button className="text-btn" onClick={() => remove(r)}>Удалить</button>
          </div>
        ) }]} />
      </Panel>
    </>
  );
}

function Audit() {
  const { data, loading, error, reload } = useLoad(() => request('/admin/audit?limit=200'), []);
  useOnRefresh(() => reload(true));
  return (
    <Panel title="Журнал действий администратора" desc="Последние 200 событий">
      <Loading loading={loading && !data} error={error} />
      <Table rows={data?.logs || []} empty="Событий пока нет" cols={[
        { label: 'Время', render: (r) => fmtDateTime(r.createdAt) },
        { label: 'Кто', render: (r) => r.actorName || '—' },
        { label: 'Действие', key: 'action' },
        { label: 'Объект', render: (r) => `${r.entityType}${r.entityId ? ` #${r.entityId}` : ''}` },
        { label: 'IP', key: 'ip' }
      ]} />
    </Panel>
  );
}
