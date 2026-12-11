import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { can } from '../auth.ts';
import type { Pool } from '../db.ts';
import { notFound, route } from '../http.ts';
import { logger } from '../logger.ts';
import { pushEnabled, queuePush } from '../push.ts';

/** How long logs are kept. */
const KEEP_DAYS = 30;
/** A ping writes presence at most this often per person (the dot polls more often; the database need not know). */
const PRESENCE_WRITE_SECONDS = 60;

const header = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Words that must never reach the log table, whatever a client sends by mistake. */
const SECRET_KEY = /pass|token|secret|authorization|cookie|otp/i;
function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4) return '…';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 40)
        .map(([k, v]) => [k, SECRET_KEY.test(k) ? '[hidden]' : scrub(v, depth + 1)])
    );
  }
  if (typeof value === 'string') return value.slice(0, 500);
  return value;
}

const entry = z.object({
  level: z.enum(['crash', 'error', 'warn', 'info']),
  kind: z.string().trim().min(1).max(60),
  message: z.string().trim().min(1).max(4000),
  context: z.record(z.string(), z.unknown()).optional(),
  at: z.string().datetime({ offset: true }).optional(),
});
const logsInput = z.object({ entries: z.array(entry).min(1).max(50) });

/** Who is the app, from the headers every app request carries. */
function clientOf(req: { header(name: string): string | undefined }) {
  const notif = req.header('x-notifications');
  return {
    platform: header(req.header('x-app-platform'), 20),
    appVersion: header(req.header('x-app-version'), 40),
    device: header(req.header('x-device')),
    notificationsEnabled: notif === '1' ? true : notif === '0' ? false : null,
  };
}

/**
 * Opens one GitHub issue per new crash message a day, when GITHUB_ISSUES_TOKEN and GITHUB_ISSUES_REPO
 * ("owner/name") are set on the server. The token stays on the server; the apps never see it.
 */
async function reportToGitHub(pool: Pool, crash: { message: string; kind: string; appVersion: string | null; device: string | null }) {
  const token = process.env.GITHUB_ISSUES_TOKEN;
  const repo = process.env.GITHUB_ISSUES_REPO;
  if (!token || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
  const head = crash.message.slice(0, 200);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM client_logs WHERE level = 'crash' AND left(message, 200) = $1 AND created_at > NOW() - INTERVAL '1 day';`,
    [head]
  );
  if (rows[0].n > 1) return; // already reported today
  const title = `[crash] ${crash.message.split('\n')[0].slice(0, 120)}`;
  const body = [`**النوع:** ${crash.kind}`, `**النسخة:** ${crash.appVersion ?? '؟'}`, `**الجهاز:** ${crash.device ?? '؟'}`, '', '```', crash.message.slice(0, 6000), '```'].join('\n');
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'bukhari-server' },
    body: JSON.stringify({ title, body, labels: ['crash'] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) logger.warn('monitor.github_failed', { status: res.status });
}

/**
 * The apps' health (docs: the green dot and the error log):
 * - GET  /ping           cheap "am I connected?" for the status dot; also records when this person was last seen.
 * - POST /logs           errors, conflicts and crashes from an app, in batches.
 * - GET  /logs           the log, for the super admin.
 * - GET  /presence       last seen, app version (and the phone app's own) and notifications for each person (admins).
 * - POST /test-push/:id  sends a test notification; the phone answers (POST /test-ack) when it arrives.
 */
export function monitorRouter(pool: Pool) {
  const r = Router();

  r.get('/ping', route(async (req, res) => {
    const c = clientOf(req);
    if (c.platform) {
      // One small write a minute at most per person; the dot itself may ping every few seconds.
      await pool.query(
        `INSERT INTO user_presence (user_id, last_seen_at, platform, app_version, device, notifications_enabled, android_version, android_seen_at)
         VALUES ($1, NOW(), $2, $3, $4, $5, CASE WHEN $2 = 'android' THEN $3 END, CASE WHEN $2 = 'android' THEN NOW() END)
         ON CONFLICT (user_id) DO UPDATE SET last_seen_at = NOW(), platform = EXCLUDED.platform, app_version = EXCLUDED.app_version,
           device = EXCLUDED.device, notifications_enabled = COALESCE(EXCLUDED.notifications_enabled, user_presence.notifications_enabled),
           android_version = COALESCE(EXCLUDED.android_version, user_presence.android_version),
           android_seen_at = COALESCE(EXCLUDED.android_seen_at, user_presence.android_seen_at)
         WHERE user_presence.last_seen_at IS NULL OR user_presence.last_seen_at < NOW() - make_interval(secs => $6)
            OR user_presence.app_version IS DISTINCT FROM EXCLUDED.app_version
            OR user_presence.platform IS DISTINCT FROM EXCLUDED.platform
            OR (EXCLUDED.notifications_enabled IS NOT NULL AND user_presence.notifications_enabled IS DISTINCT FROM EXCLUDED.notifications_enabled);`,
        [req.user!.id, c.platform, c.appVersion, c.device, c.notificationsEnabled, PRESENCE_WRITE_SECONDS]
      );
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, at: new Date().toISOString() });
  }));

  r.post('/logs', route(async (req, res) => {
    const { entries } = logsInput.parse(req.body);
    const c = clientOf(req);
    const values: unknown[] = [];
    const rows = entries.map((e, i) => {
      const o = i * 9;
      values.push(req.user!.id, e.level, e.kind, e.message, e.context ? JSON.stringify(scrub(e.context)) : null, c.platform, c.appVersion, c.device, e.at ?? new Date().toISOString());
      return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}::jsonb, $${o + 6}, $${o + 7}, $${o + 8}, $${o + 9}::timestamptz)`;
    });
    await pool.query(
      `INSERT INTO client_logs (user_id, level, kind, message, context, platform, app_version, device, happened_at) VALUES ${rows.join(', ')};`,
      values
    );
    // Old rows go now and then, so the table never grows without end.
    if (Math.random() < 0.05) await pool.query(`DELETE FROM client_logs WHERE created_at < NOW() - make_interval(days => $1);`, [KEEP_DAYS]);
    for (const e of entries.filter((x) => x.level === 'crash').slice(0, 3)) {
      reportToGitHub(pool, { message: e.message, kind: e.kind, appVersion: c.appVersion, device: c.device })
        .catch((err) => logger.warn('monitor.github_failed', { message: err instanceof Error ? err.message : String(err) }));
    }
    res.status(201).json({ success: true, saved: entries.length });
  }));

  r.get('/logs', can('logs.read'), route(async (req, res) => {
    const q = z.object({
      level: z.enum(['crash', 'error', 'warn', 'info']).optional(),
      userId: z.string().max(120).optional(),
      platform: z.string().max(20).optional(),
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100),
    }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT l.id, l.user_id, u.name AS user_name, l.level, l.kind, l.message, l.context, l.platform, l.app_version, l.device,
              l.happened_at, l.created_at
         FROM client_logs l LEFT JOIN app_users u ON u.id = l.user_id
        WHERE ($1::text IS NULL OR l.level = $1) AND ($2::text IS NULL OR l.user_id = $2) AND ($3::text IS NULL OR l.platform = $3)
          AND ($4::bigint IS NULL OR l.id < $4)
        ORDER BY l.id DESC LIMIT $5;`,
      [q.level ?? null, q.userId ?? null, q.platform ?? null, q.before ?? null, q.limit]
    );
    res.json({
      success: true,
      logs: rows.map((x) => ({
        id: Number(x.id), userId: x.user_id, userName: x.user_name, level: x.level, kind: x.kind, message: x.message, context: x.context,
        platform: x.platform, appVersion: x.app_version, device: x.device, happenedAt: x.happened_at, createdAt: x.created_at,
      })),
    });
  }));

  r.get('/presence', can('people.presence'), route(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id AS user_id, p.last_seen_at, p.platform, p.app_version, p.android_version, p.android_seen_at, p.notifications_enabled, p.test_sent_at, p.test_ack_at,
              EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = u.id) AS has_device
         FROM app_users u LEFT JOIN user_presence p ON p.user_id = u.id
        WHERE u.status = 'approved';`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      pushEnabled: pushEnabled(),
      presence: rows.map((x) => ({
        userId: x.user_id, lastSeenAt: x.last_seen_at, platform: x.platform, appVersion: x.app_version,
        // The phone app's version on its own (the last platform may be the website).
        androidVersion: x.android_version, androidSeenAt: x.android_seen_at,
        notificationsEnabled: x.notifications_enabled, hasDevice: x.has_device, testSentAt: x.test_sent_at, testAckAt: x.test_ack_at,
      })),
    });
  }));

  r.post('/test-push/:userId', can('people.presence'), route(async (req, res) => {
    const userId = String(req.params.userId);
    const { rows } = await pool.query(
      `SELECT u.id, EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = u.id) AS has_device FROM app_users u WHERE u.id = $1 AND u.status = 'approved';`,
      [userId]
    );
    if (!rows[0]) throw notFound('المستخدم غير موجود');
    const testId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO user_presence (user_id, test_id, test_sent_at, test_ack_at) VALUES ($1, $2, NOW(), NULL)
       ON CONFLICT (user_id) DO UPDATE SET test_id = EXCLUDED.test_id, test_sent_at = NOW(), test_ack_at = NULL;`,
      [userId, testId]
    );
    const sent = pushEnabled() && rows[0].has_device;
    if (sent) {
      queuePush({
        title: 'إشعار تجربة',
        description: 'لو وصلك ده يبقى الإشعارات شغالة عندك ✓',
        targetUserId: userId,
        dataOnly: true,
        data: { kind: 'push_test', testId },
      });
    }
    res.json({
      success: true,
      sent,
      reason: sent ? null : !pushEnabled() ? 'الإشعارات غير مفعّلة على الخادم' : 'لا يوجد موبايل مسجّل لهذا الشخص (لم يفتح التطبيق أو سجّل خروج)',
    });
  }));

  r.post('/test-ack', route(async (req, res) => {
    const { testId } = z.object({ testId: z.string().uuid() }).parse(req.body);
    await pool.query(`UPDATE user_presence SET test_ack_at = NOW() WHERE user_id = $1 AND test_id = $2;`, [req.user!.id, testId]);
    res.json({ success: true });
  }));

  return r;
}
