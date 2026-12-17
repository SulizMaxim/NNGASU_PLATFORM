import React, { useState } from 'react';
import { request, useApp, roleNames } from '../lib.jsx';
import { Panel } from '../ui.jsx';

export default function Profile() {
  const { user, meta, act } = useApp();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const name = (list, id) => list.find((x) => Number(x.id) === Number(id))?.name;
  const rows = [
    ['Роль', roleNames[user.role]], ['Почта', user.email],
    user.role !== 'admin' && ['Факультет', name(meta.faculties, user.facultyId)],
    user.role !== 'admin' && ['Кафедра', name(meta.departments, user.departmentId)],
    user.role === 'student' && ['Направление', name(meta.directions, user.directionId)],
    user.role === 'student' && ['Группа', user.groupName]
  ].filter(Boolean);

  async function change(e) {
    e.preventDefault();
    if (await act(() => request('/auth/change-password', { method: 'POST', body: pw }), 'Пароль изменён')) setPw({ currentPassword: '', newPassword: '' });
  }
  return (
    <>
      <div className="panel-card profile-card">
        <div className="profile-large">{user.fullName.split(' ').map((x) => x[0]).slice(0, 2).join('')}</div>
        <div>
          <h2>{user.fullName}</h2>
          <table><tbody>{rows.map(([k, v]) => <tr key={k}><td className="muted" style={{ paddingRight: 16 }}>{k}</td><td>{v || '—'}</td></tr>)}</tbody></table>
        </div>
      </div>
      <Panel title="Смена пароля">
        <form className="form-grid" onSubmit={change}>
          <label>Текущий пароль<input type="password" required autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></label>
          <label>Новый пароль (не менее 10 символов)<input type="password" required minLength={10} autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></label>
          <div className="form-actions"><button className="primary-btn">Изменить пароль</button></div>
        </form>
      </Panel>
    </>
  );
}
