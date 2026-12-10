import React, { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { DATA_ROOT_KEY } from '../data/queries';
import { errorMessage } from '../services/api';
import { type ClientLog, type LogLevel, MonitorApi } from '../services/monitorApi';

const PAGE = 100;

const LEVELS: Array<{ value: '' | LogLevel; label: string }> = [
  { value: '', label: 'الكل' },
  { value: 'crash', label: 'قفلة مفاجئة' },
  { value: 'error', label: 'خطأ' },
  { value: 'warn', label: 'تحذير (تعارض، فشل مزامنة)' },
  { value: 'info', label: 'معلومة' },
];

const LEVEL_STYLE: Record<LogLevel, string> = {
  crash: 'bg-red-100 text-red-900 border-red-300',
  error: 'bg-orange-50 text-orange-900 border-orange-300',
  warn: 'bg-amber-50 text-amber-900 border-amber-300',
  info: 'bg-slate-100 text-slate-700 border-slate-300',
};
const LEVEL_NAME: Record<LogLevel, string> = { crash: 'قفلة', error: 'خطأ', warn: 'تحذير', info: 'معلومة' };

function when(iso: string) {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'medium' });
}

/** Errors, conflicts and crashes the app and the site sent (super admin only, kept 30 days). */
export const ClientLogsView: React.FC = () => {
  const [level, setLevel] = useState<'' | LogLevel>('');
  const [platform, setPlatform] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const query = useInfiniteQuery({
    queryKey: [...DATA_ROOT_KEY, 'client-logs', level, platform],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => MonitorApi.logs({ level: level || undefined, platform: platform || undefined, before: pageParam, limit: PAGE }),
    getNextPageParam: (last: ClientLog[]) => (last.length === PAGE ? last[last.length - 1].id : undefined),
  });
  const rows = query.data?.pages.flat() ?? [];

  return (
    <section className="space-y-4" aria-labelledby="client-logs-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="client-logs-title" className="text-lg font-bold text-ink">سجل أخطاء التطبيق والموقع</h2>
          <p className="text-xs text-muted">الأخطاء والتعارضات والقفلات اللي حصلت عند الناس، مع النسخة والجهاز. بتتمسح بعد 30 يوم.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="text-xs text-ink-soft">
            النوع
            <select value={level} onChange={(e) => setLevel(e.target.value as '' | LogLevel)} className="block mt-1 bg-white border border-line rounded-xl px-3 py-2 text-xs">
              {LEVELS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="text-xs text-ink-soft">
            المصدر
            <select value={platform} onChange={(e) => setPlatform(e.target.value)} className="block mt-1 bg-white border border-line rounded-xl px-3 py-2 text-xs">
              <option value="">الكل</option>
              <option value="android">التطبيق</option>
              <option value="web">الموقع</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="self-end px-3 py-2 rounded-xl border border-line text-xs font-bold text-ink hover:bg-white cursor-pointer"
          >
            تحديث
          </button>
        </div>
      </div>

      {query.isLoading && <p role="status" className="text-sm text-muted">جارٍ التحميل…</p>}
      {query.error && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl p-3">{errorMessage(query.error)}</p>}
      {!query.isLoading && rows.length === 0 && !query.error && (
        <p className="text-sm text-muted bg-white rounded-xl border border-line/40 p-6 text-center">مفيش أخطاء متسجلة 👍</p>
      )}

      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="bg-white rounded-xl border border-line/40 p-3 text-xs">
            <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="w-full text-right cursor-pointer" aria-expanded={open === r.id}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-2 py-0.5 rounded-full border font-bold ${LEVEL_STYLE[r.level]}`}>{LEVEL_NAME[r.level]}</span>
                <span className="font-semibold text-ink">{r.userName ?? 'غير معروف'}</span>
                <span className="text-muted">{r.platform === 'web' ? 'الموقع' : r.platform === 'android' ? 'التطبيق' : r.platform ?? ''}{r.appVersion ? ` ${r.appVersion}` : ''}</span>
                <span className="text-muted font-mono me-auto">{when(r.happenedAt)}</span>
              </div>
              <p className="mt-1.5 text-ink-soft break-words line-clamp-2" dir="auto">{r.message.split('\n')[0]}</p>
            </button>
            {open === r.id && (
              <div className="mt-2 space-y-2">
                {r.device && <p className="text-muted">الجهاز: <span dir="auto">{r.device}</span></p>}
                <pre className="bg-canvas rounded-lg p-2 overflow-x-auto whitespace-pre-wrap break-words text-[11px]" dir="ltr">{r.message}</pre>
                {r.context && <pre className="bg-canvas rounded-lg p-2 overflow-x-auto text-[11px]" dir="ltr">{JSON.stringify(r.context, null, 2)}</pre>}
              </div>
            )}
          </li>
        ))}
      </ul>

      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="px-4 py-2 rounded-xl border border-line text-xs font-bold text-ink hover:bg-white cursor-pointer disabled:opacity-60"
        >
          {query.isFetchingNextPage ? 'جارٍ التحميل…' : 'عرض الأقدم'}
        </button>
      )}
    </section>
  );
};
