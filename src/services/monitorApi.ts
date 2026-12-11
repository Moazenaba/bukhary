import { api } from './api';

export type LogLevel = 'crash' | 'error' | 'warn' | 'info';

export interface ClientLog {
  id: number;
  userId: string | null;
  userName: string | null;
  level: LogLevel;
  kind: string;
  message: string;
  context: Record<string, unknown> | null;
  platform: string | null;
  appVersion: string | null;
  device: string | null;
  happenedAt: string;
  createdAt: string;
}

export interface Presence {
  userId: string;
  lastSeenAt: string | null;
  platform: string | null;
  appVersion: string | null;
  /** The phone app's own version and when it was last opened (kept when the website is opened afterwards). */
  androidVersion?: string | null;
  androidSeenAt?: string | null;
  notificationsEnabled: boolean | null;
  hasDevice: boolean;
  testSentAt: string | null;
  testAckAt: string | null;
}

/** The apps' health (server/routes/monitor.ts). */
export const MonitorApi = {
  logs: (q: { level?: LogLevel; platform?: string; before?: number; limit?: number }) => {
    const params = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => v !== undefined && v !== '' && params.set(k, String(v)));
    return api<{ logs: ClientLog[] }>(`/monitor/logs?${params}`).then((r) => r.logs);
  },
  presence: () => api<{ presence: Presence[]; pushEnabled: boolean }>('/monitor/presence'),
  testPush: (userId: string) =>
    api<{ sent: boolean; reason: string | null }>(`/monitor/test-push/${encodeURIComponent(userId)}`, { method: 'POST' }),
};

/** Compares «1.1.45» with «1.1.47» part by part: negative when [a] is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export type VersionState = 'latest' | 'old' | 'none';

/** Whether a person's phone app is the newest published one; «none» when the app was never opened. */
export function versionState(p: Presence | undefined, latest: string | null | undefined): VersionState | null {
  const v = p?.androidVersion ?? (p?.platform === 'android' ? p.appVersion : null);
  if (!v) return 'none';
  if (!latest) return null;
  return compareVersions(v, latest) >= 0 ? 'latest' : 'old';
}

/** «من دقيقتين», «من 3 ساعات», «من 4 أيام». */
export function agoText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'لم يظهر بعد';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return 'الآن';
  const m = Math.round(s / 60);
  if (m < 60) return m <= 2 ? 'من دقيقتين' : `من ${m} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return h <= 1 ? 'من ساعة' : h === 2 ? 'من ساعتين' : `من ${h} ساعات`;
  const d = Math.round(h / 24);
  return d <= 1 ? 'من يوم' : d === 2 ? 'من يومين' : `من ${d} أيام`;
}

/** Green within 2 minutes (the app pings every 15 seconds while open), amber within a day, grey otherwise. */
export function seenTone(iso: string | null | undefined, now = Date.now()): 'online' | 'recent' | 'away' {
  if (!iso) return 'away';
  const s = (now - Date.parse(iso)) / 1000;
  return s < 120 ? 'online' : s < 86_400 ? 'recent' : 'away';
}
