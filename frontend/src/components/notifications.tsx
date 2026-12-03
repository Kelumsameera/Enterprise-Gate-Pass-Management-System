'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { useData } from '@/hooks/data';
import { say, t } from '@/i18n';
import { useSession } from '@/providers/session';
import { api, request } from '@/services/api';
import { dateTime } from '@/utils/format';
import { Icon } from './icons';
import { Badge, Button, Empty } from './ui';

type Data = ReturnType<typeof useData<any[]>>;

/** Notifications count as read once they are on the screen. They keep their "New" label until the list is closed. */
export function NotificationList({ of: d, onOpen }: { of: Data; onOpen?: () => void }) {
  const [fresh, setFresh] = useState<number[]>([]);
  const { reload } = d, unread = (d.data ?? []).filter((x) => !x.readAt).map((x) => x.id).join();
  useEffect(() => {
    if (!unread) return;
    const ids = unread.split(',').map(Number);
    // Sent as a background request: a new notification on an unattended screen must not keep the session alive.
    request('POST', '/notifications/read', { ids }, undefined, true).then(() => { setFresh((f) => [...f, ...ids]); reload(); }, () => {});
  }, [unread, reload]);
  if (!d.data?.length) return <Empty>{t('No notifications yet.')}</Empty>;
  return <ul className="list">{d.data.map((x) => <li key={x.id}>
    <div className="grow wrap">{x.link ? <Link href={x.link} onClick={onOpen}>{x.title}</Link> : <strong>{x.title}</strong>}<div className="small lines">{x.body}</div><div className="muted small">{dateTime(x.createdAt)}</div></div>
    {(!x.readAt || fresh.includes(x.id)) && <Badge tone="info">{t('New')}</Badge>}</li>)}</ul>;
}

/** Empties the list up to the moment it was loaded, so a notification nobody has seen yet stays. */
export function ClearNotifications({ of: d }: { of: Data }) {
  const { toast } = useSession(), [busy, setBusy] = useState(false);
  if (!d.data?.length) return null;
  const clear = async () => {
    setBusy(true);
    await api.post('/notifications/clear', { until: d.meta.at }).then(() => { d.reload(); toast(say('Notifications cleared')); }, (e) => toast(e.message, 'bad'));
    setBusy(false);
  };
  return <Button variant="plain" disabled={busy} onClick={clear}><Icon name="trash" />{t('Clear all')}</Button>;
}
