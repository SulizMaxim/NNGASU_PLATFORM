import React from 'react';
import { request, useApp, useLoad, useOnRefresh, fmtDateTime, pageForUrl } from '../lib.jsx';
import { Panel, Badge, Loading } from '../ui.jsx';

export default function Notifications() {
  const { act, setPage, setOpenChatId, refreshBadges } = useApp();
  const { data, loading, error, reload } = useLoad(() => request('/notifications'), [], 30000);
  useOnRefresh(() => reload(true));
  const rows = data?.notifications || [];

  async function follow(n) {
    if (!n.readAt) await request(`/notifications/${n.id}/read`, { method: 'PATCH' }).catch(() => {});
    refreshBadges();
    const chat = /^\/chats\/(\d+)/.exec(n.targetUrl || '');
    if (chat) setOpenChatId(Number(chat[1]));
    setPage(pageForUrl(n.targetUrl));
  }
  const readAll = async () => { if (await act(() => request('/notifications/read-all', { method: 'PATCH' }), 'Все уведомления прочитаны')) { reload(true); refreshBadges(); } };

  return (
    <Panel title="Уведомления" desc="Задания, оценки, расписание и личные сообщения" actions={<button className="text-btn" onClick={readAll}>Отметить все прочитанными</button>}>
      <Loading loading={loading && !data} error={error} />
      {!loading && !rows.length && <div className="empty-state"><strong>Уведомлений нет</strong></div>}
      <div className="upcoming">
        {rows.map((n) => (
          <div key={n.id} className="item clickable" onClick={() => follow(n)} style={n.readAt ? { opacity: 0.65 } : { borderColor: '#9ccbe8', background: '#f6fbfe' }}>
            <div><strong>{n.title}</strong>{n.body && <div className="muted">{n.body}</div>}</div>
            <div className="muted">{fmtDateTime(n.createdAt)} {!n.readAt && <Badge tone="blue">Новое</Badge>}</div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
