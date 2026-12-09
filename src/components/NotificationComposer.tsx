import React, { useEffect, useMemo, useState } from 'react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { Committee, NotificationItem } from '../types';
import { AuthService } from '../services/AuthService';
import { errorMessage } from '../services/api';
import { type Audience, StaffApi } from '../services/staffApi';
import { toast } from './Toasts';

interface NotificationComposerProps {
  committees: Committee[];
  onClose: () => void;
  onSent: () => void;
}

type TargetPreset = 'all' | 'observer' | 'ceremony_sheikh' | 'users';
const TARGET_PRESETS: { key: TargetPreset; label: string }[] = [
  { key: 'all', label: 'الجميع' },
  { key: 'observer', label: 'المراقبون' },
  { key: 'ceremony_sheikh', label: 'مشايخ الحفلات' },
  { key: 'users', label: 'مستخدمون محددون' },
];

/**
 * Admins and the exams manager: one message to a chosen audience. The server
 * resolves who is reached (never a super admin) and pushes it to their phones.
 */
export const NotificationComposer: React.FC<NotificationComposerProps> = ({ committees: _committees, onClose, onSent }) => {
  useEscapeKey(onClose);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<NotificationItem['type']>('info');
  const [preset, setPreset] = useState<TargetPreset>('all');
  const [userIds, setUserIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [count, setCount] = useState<number | null>(null);
  const [sending, setSending] = useState(false);

  const me = AuthService.getCurrentUser();
  const visibleForMe = (role: string) => {
    if (!me) return false;
    if (me.role === 'super_admin') return true;
    if (me.role === 'admin') return role !== 'super_admin';
    if (me.role === 'exams_manager') return role !== 'super_admin' && role !== 'admin';
    return role === 'committee_head' || role === 'sheikh';
  };
  const people = AuthService.getUsers().filter(
    (u) => u.status === 'approved' && u.id !== me?.id && visibleForMe(u.role)
  );
  const audience: Audience | null = useMemo(() => {
    switch (preset) {
      case 'all':
        return { kind: 'all' };
      case 'observer':
        return { kind: 'staffRole', staffRole: 'observer' };
      case 'ceremony_sheikh':
        return { kind: 'staffRole', staffRole: 'ceremony_sheikh' };
      case 'users':
        return userIds.length ? { kind: 'users', userIds } : null;
    }
  }, [preset, userIds]);

  useEffect(() => {
    setCount(null);
    if (!audience) return;
    const t = setTimeout(() => {
      StaffApi.preview(audience)
        .then((r) => setCount(r.recipients))
        .catch(() => setCount(null));
    }, 300);
    return () => clearTimeout(t);
  }, [audience]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!audience) return toast.error('اختر من سيصلهم التنبيه');
    setSending(true);
    try {
      const r = await StaffApi.send({ title: title.trim(), description: description.trim(), type, audience });
      toast.success(`تم إرسال التنبيه إلى ${r.recipients} شخص`);
      onSent();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const field = 'w-full bg-white border border-line rounded-xl px-3 py-2 text-xs outline-none focus:border-brand';
  const shown = people.filter((p) => !search.trim() || p.name.includes(search.trim()) || (p.phone ?? '').includes(search.trim()));

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3 text-right" role="dialog" aria-modal="true" aria-labelledby="composer-title">
      <form onSubmit={submit} className="bg-white w-full max-w-lg rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto border border-line/50 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 id="composer-title" className="font-bold text-sm text-ink">إرسال تنبيه</h3>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="w-8 h-8 rounded-lg text-muted hover:text-ink cursor-pointer">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-bold text-ink mb-1">إلى من؟</legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {TARGET_PRESETS.map((k) => (
              <button
                key={k.key}
                type="button"
                aria-pressed={preset === k.key}
                onClick={() => setPreset(k.key)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer text-center transition-all ${
                  preset === k.key ? 'bg-brand text-white border-brand shadow-xs' : 'bg-white border-line text-ink-soft hover:bg-slate-50'
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>

          {preset === 'users' && (
            <div className="space-y-1.5 pt-1">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ابحث بالاسم أو الرقم..." className={field} aria-label="بحث" />
              <div className="max-h-44 overflow-y-auto border border-line rounded-xl p-2 space-y-1.5">
                {shown.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-xs cursor-pointer py-0.5">
                    <input
                      type="checkbox"
                      checked={userIds.includes(p.id)}
                      onChange={(e) => setUserIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id)))}
                    />
                    <span className="font-semibold">{p.name}</span>
                    <span className="text-muted">({AuthService.getRoleLabel(p.role)})</span>
                  </label>
                ))}
                {shown.length === 0 && <p className="text-muted text-xs">لا يوجد مستخدمون مطابقون</p>}
              </div>
            </div>
          )}
          <p className="text-xs text-muted" aria-live="polite">
            {audience ? (count === null ? 'جارٍ حساب عدد المستلمين…' : `سيصل إلى ${count} شخص`) : 'اختر شخصاً واحداً على الأقل'}
          </p>
        </fieldset>

        <label className="block text-xs text-ink-soft">
          العنوان
          <input required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} className={field} />
        </label>
        <label className="block text-xs text-ink-soft">
          نص التنبيه
          <textarea rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} className={field} />
        </label>
        <label className="block text-xs text-ink-soft">
          النوع
          <select value={type} onChange={(e) => setType(e.target.value as NotificationItem['type'])} className={field}>
            <option value="info">معلومة</option>
            <option value="success">إنجاز</option>
            <option value="urgent">عاجل</option>
          </select>
        </label>
        <button
          type="submit"
          disabled={sending || !title.trim() || !audience || count === 0}
          className="w-full py-2.5 rounded-xl bg-brand text-white font-bold text-xs cursor-pointer disabled:opacity-60"
        >
          {sending ? 'جارٍ الإرسال...' : 'إرسال'}
        </button>
      </form>
    </div>
  );
};
