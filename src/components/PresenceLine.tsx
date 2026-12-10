import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DATA_ROOT_KEY } from '../data/queries';
import { AuthService } from '../services/AuthService';
import { errorMessage } from '../services/api';
import { MonitorApi, type Presence, agoText, seenTone } from '../services/monitorApi';

const PRESENCE_KEY = [...DATA_ROOT_KEY, 'presence'];

/** Everyone's presence, once for the whole list, refreshed every 30 seconds while the list is open. */
export function usePresence() {
  const allowed = AuthService.can('people.presence');
  const q = useQuery({
    queryKey: PRESENCE_KEY,
    queryFn: MonitorApi.presence,
    enabled: allowed,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
  const byUser = new Map<string, Presence>((q.data?.presence ?? []).map((p) => [p.userId, p]));
  return { allowed, byUser, pushEnabled: q.data?.pushEnabled ?? false };
}

const DOT: Record<ReturnType<typeof seenTone>, string> = { online: 'bg-emerald-500', recent: 'bg-amber-400', away: 'bg-slate-300' };

/**
 * One person's line: last seen, app version, whether notifications reach them, and a test notification.
 * The test is answered by the phone itself, so «وصل ✓» means it really arrived.
 */
export const PresenceLine: React.FC<{ userId: string; presence: Presence | undefined }> = ({ userId, presence: p }) => {
  const client = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tone = seenTone(p?.lastSeenAt);
  const notif = !p?.hasDevice
    ? 'مفيش موبايل متسجّل'
    : p.notificationsEnabled === false
    ? 'الإشعارات مقفولة من الموبايل'
    : p.notificationsEnabled
    ? 'الإشعارات شغالة'
    : 'الإشعارات: غير معروف';
  const test = p?.testSentAt
    ? p.testAckAt
      ? `إشعار التجربة وصل ✓ (${agoText(p.testAckAt)})`
      : Date.now() - Date.parse(p.testSentAt) < 120_000
      ? 'إشعار التجربة اتبعت، مستنيين الموبايل يرد…'
      : 'إشعار التجربة ما وصلش ✗'
    : null;

  const sendTest = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await MonitorApi.testPush(userId);
      setNote(r.sent ? 'اتبعت. لو الموبايل استلمه هيظهر «وصل ✓» خلال ثواني.' : r.reason);
      await client.invalidateQueries({ queryKey: PRESENCE_KEY });
      // Look again shortly: the phone answers within seconds when it is reachable.
      setTimeout(() => void client.invalidateQueries({ queryKey: PRESENCE_KEY }), 8000);
      setTimeout(() => void client.invalidateQueries({ queryKey: PRESENCE_KEY }), 20000);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1.5 text-[11px] text-slate-600 space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full ${DOT[tone]}`} />
          آخر ظهور: {agoText(p?.lastSeenAt)}
        </span>
        {p?.appVersion && <span>· {p.platform === 'web' ? 'الموقع' : 'التطبيق'} {p.appVersion}</span>}
        <span className={p?.notificationsEnabled === false || !p?.hasDevice ? 'text-rose-700 font-semibold' : ''}>· {notif}</span>
        <button
          type="button"
          onClick={() => void sendTest()}
          disabled={busy}
          className="px-2 py-0.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-bold cursor-pointer disabled:opacity-60"
        >
          {busy ? 'جارٍ الإرسال…' : 'إشعار تجربة'}
        </button>
      </div>
      {test && <p className={p?.testAckAt ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>{test}</p>}
      {note && <p role="status" className="text-slate-500">{note}</p>}
    </div>
  );
};
