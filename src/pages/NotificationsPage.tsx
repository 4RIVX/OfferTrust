import { useCallback, useEffect, useState } from 'react';
import { Bell, Check } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { updateFirestoreFields } from '../lib/firestoreSync';
import type { NotificationItem } from '../shared/types';

export function NotificationsPage() {
  const { profile, isDemo } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ notifications: NotificationItem[] }>('/api/notifications');
      setNotifications(res.notifications);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [profile?.uid]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const markRead = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
      if (!isDemo) {
        await updateFirestoreFields('notifications', id, { read: true });
      }
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark notification as read.');
    }
  };

  return (
    <AppShell title="Notifications" breadcrumb="Workspace / Alerts">
      <div className="space-y-4 max-w-3xl">
        {error && (
          <div role="alert" className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl">
            {error}
          </div>
        )}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-slate-900" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-950">Workflow Alerts</h2>
            </div>
            <span className="text-xs text-slate-500 tabular-nums">
              {notifications.filter((n) => !n.read).length} unread
            </span>
          </div>

          {loading ? (
            <div className="p-8 text-sm text-slate-500">Loading notifications...</div>
          ) : notifications.length === 0 ? (
            <div className="p-8 text-sm text-slate-500">No workflow notifications yet.</div>
          ) : (
          <div className="divide-y divide-slate-200">
            {notifications.map((n) => (
              <div
                key={n.id}
                className={`p-5 flex items-start justify-between gap-4 ${
                  n.read ? 'bg-white' : 'bg-slate-50'
                }`}
              >
                <div>
                  <p className="text-sm font-semibold text-slate-950">{n.title}</p>
                  <p className="text-sm text-slate-600 mt-1">{n.message}</p>
                  <p className="text-xs text-slate-400 font-mono tabular-nums mt-1.5">
                    {new Date(n.createdAt).toLocaleString()}
                  </p>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => void markRead(n.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-100 shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Mark Read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
    </AppShell>
  );
}
