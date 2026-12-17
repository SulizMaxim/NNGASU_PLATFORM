import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, Send, Users } from 'lucide-react';
import { API, request, useApp, useLoad, useOnRefresh, fmtDateTime, readBase64, fileSize, roleNames, ALLOWED_ACCEPT, MAX_FILE } from '../lib.jsx';
import { Panel, Badge, Loading, Select } from '../ui.jsx';

const typeLabel = { group: 'Группа', teachers: 'Преподаватели', direct: 'Личный' };

export default function Chats() {
  const { user, act, openChatId, setOpenChatId, refreshBadges } = useApp();
  const [activeId, setActiveId] = useState(openChatId);
  const list = useLoad(() => request('/chats'), [], 10000);
  const contactsQ = useLoad(() => request('/chat-contacts'), []);
  useOnRefresh(() => list.reload(true));
  useEffect(() => { if (openChatId) { setActiveId(openChatId); setOpenChatId(null); } }, [openChatId, setOpenChatId]);

  const [search, setSearch] = useState(''), [peer, setPeer] = useState(''), [groupId, setGroupId] = useState('');
  const chats = list.data?.chats || [];
  const contacts = (contactsQ.data?.contacts || []).filter((c) => `${c.fullName} ${c.groupName || ''} ${c.subjectName || ''}`.toLowerCase().includes(search.toLowerCase()));
  const groups = contactsQ.data?.groups || [];

  async function open(promise) {
    const r = await act(() => promise);
    if (r?.id) { setActiveId(r.id); list.reload(true); setPeer(''); setGroupId(''); }
  }
  const active = chats.find((c) => c.id === activeId);

  return (
    <div className="chat-layout">
      <Panel title="Чаты" desc="Группа, преподаватели и личные переписки">
        <div className="toolbar">
          <label style={{ flex: 1 }}>Новый личный чат
            <input placeholder="Поиск по имени, группе, дисциплине" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <Select label="Собеседник" value={peer} onChange={setPeer} placeholder="Выберите…" options={contacts.map((c) => [c.id, `${c.fullName}${c.groupName ? ` — ${c.groupName}` : ''}${c.subjectName ? ` — ${c.subjectName}` : ''}${c.role && user.role === 'admin' ? ` (${roleNames[c.role]})` : ''}`])} />
          <button className="primary-btn" disabled={!peer} onClick={() => open(request('/chats', { method: 'POST', body: { memberIds: [Number(peer)] } }))}>Написать</button>
          {user.role !== 'student' && groups.length > 0 && (
            <>
              <Select label="Чат группы" value={groupId} onChange={setGroupId} placeholder="Выберите группу…" options={groups.map((g) => [g.id, g.name])} />
              <button className="approve-btn" disabled={!groupId} onClick={() => open(request('/chats', { method: 'POST', body: { groupId: Number(groupId) } }))}>Открыть</button>
            </>
          )}
        </div>
        {!contacts.length && !contactsQ.loading && <div className="note" style={{ paddingTop: 12 }}>Нет доступных контактов. Студент и преподаватель видят друг друга по назначению на группу или по общей кафедре.</div>}
        <Loading loading={list.loading && !list.data} error={list.error} />
        <div className="chat-list">
          {chats.map((c) => (
            <button key={c.id} className={`chat-item ${c.id === activeId ? 'selected' : ''}`} onClick={() => setActiveId(c.id)}>
              <MessageCircle size={18} />
              <div className="meta"><strong>{c.title || 'Чат'}</strong><span className="last">{typeLabel[c.chatType]} · {c.lastMessage || 'Сообщений пока нет'}</span></div>
              {c.unreadCount > 0 && <span className="count-badge">{c.unreadCount}</span>}
            </button>
          ))}
          {!chats.length && !list.loading && <div className="empty-state"><strong>Чатов пока нет</strong><span>{user.role === 'student' ? 'Чат группы появится после назначения учебной группы.' : 'Выберите собеседника выше.'}</span></div>}
        </div>
      </Panel>
      {active ? <Conversation key={active.id} chat={active} onChanged={() => { list.reload(true); refreshBadges(); }} /> : <Panel title="Сообщения"><div className="empty-state"><strong>Выберите чат слева</strong></div></Panel>}
    </div>
  );
}

function Conversation({ chat, onChanged }) {
  const { user, act } = useApp();
  const msgs = useLoad(() => request(`/chats/${chat.id}/messages`), [chat.id], 5000);
  const members = useLoad(() => request(`/chats/${chat.id}/members`), [chat.id]);
  const [showMembers, setShowMembers] = useState(false), [body, setBody] = useState(''), [file, setFile] = useState(null), [editing, setEditing] = useState(null), [busy, setBusy] = useState(false);
  const bodyRef = useRef(null);
  const messages = msgs.data?.messages || [];
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight; onChanged(); }, [messages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(e) {
    e.preventDefault();
    setBusy(true);
    const ok = await act(async () => {
      if (editing) return request(`/chats/${chat.id}/messages/${editing.id}`, { method: 'PATCH', body: { body } });
      const attachment = file ? { name: file.name, type: file.type, data: await readBase64(file) } : undefined;
      return request(`/chats/${chat.id}/messages`, { method: 'POST', body: { body, attachment } });
    });
    setBusy(false);
    if (ok) { setBody(''); setFile(null); setEditing(null); msgs.reload(true); }
  }
  const remove = async (m) => { if (window.confirm('Удалить сообщение?') && (await act(() => request(`/chats/${chat.id}/messages/${m.id}`, { method: 'DELETE' })))) msgs.reload(true); };
  const pickFile = (e) => {
    const f = e.target.files?.[0];
    if (f && f.size > MAX_FILE) { window.alert('Файл больше 5 МБ'); e.target.value = ''; return; }
    setFile(f || null);
  };

  return (
    <section className="panel-card chat-pane">
      <div className="chat-head">
        <div><h3 style={{ margin: 0 }}>{chat.title}</h3><div className="muted" style={{ fontSize: 12 }}>{typeLabel[chat.chatType]} · участников: {chat.membersCount}</div></div>
        <button className="text-btn" onClick={() => setShowMembers(!showMembers)}><Users size={14} /> Участники</button>
      </div>
      {showMembers && (
        <div className="chat-members">
          {(members.data?.members || []).map((m) => <Badge key={m.id} tone={m.role === 'teacher' ? 'blue' : m.role === 'admin' ? 'amber' : 'gray'}>{m.fullName}{m.role !== 'student' ? ` · ${roleNames[m.role]}` : ''}</Badge>)}
        </div>
      )}
      <div className="chat-body" ref={bodyRef}>
        <Loading loading={msgs.loading && !msgs.data} error={msgs.error} />
        {!msgs.loading && !messages.length && <div className="empty-state"><strong>Сообщений пока нет</strong></div>}
        {messages.map((m) => {
          const own = Number(m.senderId) === Number(user.id);
          return (
            <div key={m.id} className={`message-item ${own ? 'own' : ''} ${m.deleted ? 'deleted' : ''}`}>
              <strong>{m.senderName}</strong>
              <p>{m.deleted ? 'Сообщение удалено' : m.body}</p>
              {m.attachments.map((a) => <a key={a.id} className="msg-file" href={`${API}/message-attachments/${a.id}`}>{a.originalName} ({fileSize(a.sizeBytes)})</a>)}
              <div><small>{fmtDateTime(m.sentAt)}{m.editedAt && !m.deleted ? ' · изменено' : ''}</small></div>
              {!m.deleted && (own || user.role === 'admin') && (
                <div className="msg-actions">
                  {own && <button className="link-btn" onClick={() => { setEditing(m); setBody(m.body); setFile(null); }}>Изменить</button>}
                  <button className="link-btn" onClick={() => remove(m)}>Удалить</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <form className="composer" onSubmit={send}>
        {editing && <div className="muted" style={{ width: '100%' }}>Редактирование сообщения · <button type="button" className="link-btn" onClick={() => { setEditing(null); setBody(''); }}>отмена</button></div>}
        <input type="text" maxLength={5000} placeholder="Сообщение" value={body} onChange={(e) => setBody(e.target.value)} />
        {!editing && <label className="file-pick">Файл<input type="file" accept={ALLOWED_ACCEPT} onChange={pickFile} /></label>}
        {file && <span className="selected-file">{file.name} ({fileSize(file.size)})</span>}
        <button className="primary-btn" style={{ height: 42, padding: '0 16px' }} disabled={busy || (!body.trim() && !file)}><Send size={16} /> {editing ? 'Сохранить' : 'Отправить'}</button>
      </form>
    </section>
  );
}
