import { useCallback, useEffect, useState } from 'react';
import type { NotificationPreferences, NotificationView } from '@khat/contracts';
import { notificationsApi } from '../api/notifications.ts';
import { normalizeApiError } from '../api/client.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateViews.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function NotificationsPage() {
  const { pushToast } = useToast();
  const [items, setItems] = useState<NotificationView[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [feed, prefData] = await Promise.all([
        notificationsApi.list({ page: 1, limit: 30 }),
        notificationsApi.getPreferences(),
      ]);
      setItems(feed.items);
      setUnreadCount(feed.unreadCount);
      setPrefs(prefData);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const togglePref = async (key: keyof NotificationPreferences) => {
    if (!prefs) return;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    try {
      await notificationsApi.updatePreferences({ [key]: next[key] });
      pushToast({ variant: 'success', title: 'Preferences updated' });
    } catch (err) {
      setPrefs(prefs);
      pushToast({ variant: 'error', title: 'Update failed', description: normalizeApiError(err).message });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Notifications</h1>
          <p className="text-sm text-slate-600">{unreadCount} unread updates</p>
        </div>
        {unreadCount > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void notificationsApi.markAllRead().then(() => {
                void load();
              })
            }
          >
            Mark all as read
          </Button>
        )}
      </div>

      {prefs && (
        <Card title="Notification Preferences" description="Choose how you receive platform updates">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                ['inAppEnabled', 'In-app feed'],
                ['emailEnabled', 'Email alerts'],
                ['smsEnabled', 'SMS alerts'],
                ['listingExpiryAlerts', 'Supply expiry reminders'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm"
              >
                <span className="font-medium text-slate-700">{label}</span>
                <input
                  type="checkbox"
                  checked={prefs[key]}
                  onChange={() => void togglePref(key)}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
              </label>
            ))}
          </div>
        </Card>
      )}

      <Card title="Recent Updates">
        {loading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : items.length === 0 ? (
          <EmptyState
            title="All caught up"
            description="You have no notifications yet. Trade, payment, and verification updates will appear here."
          />
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((item) => (
              <div key={item.id} className="flex items-start justify-between gap-4 py-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900">{item.title}</p>
                    <Badge tone={item.readAt ? 'neutral' : 'info'}>{item.type}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{item.body}</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {new Date(item.createdAt).toLocaleString()}
                  </p>
                </div>
                {!item.readAt && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void notificationsApi.markRead(item.id).then(() => {
                        void load();
                      })
                    }
                  >
                    Mark read
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
