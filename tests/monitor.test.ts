import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupApp, userWithToken, type TestApp } from './helpers.ts';

let t: TestApp;
let sa: Awaited<ReturnType<typeof userWithToken>>;
let admin: Awaited<ReturnType<typeof userWithToken>>;
let manager: Awaited<ReturnType<typeof userWithToken>>;
let sheikh: Awaited<ReturnType<typeof userWithToken>>;

const app = { 'X-App-Platform': 'android', 'X-App-Version': '1.1.46', 'X-Device': 'Samsung A10 · Android 9', 'X-Notifications': '1' };

beforeAll(async () => {
  t = await setupApp();
  sa = await userWithToken(t, { role: 'super_admin', name: 'المشرف' });
  admin = await userWithToken(t, { role: 'admin', name: 'الأدمن' });
  manager = await userWithToken(t, { role: 'exams_manager', name: 'المدير' });
  sheikh = await userWithToken(t, { role: 'sheikh', name: 'الشيخ' });
});
afterAll(async () => {
  await t.pool.end();
});

describe('ping and presence', () => {
  it('a ping answers and records the app, its version and notifications, at most once a minute', async () => {
    const res = await t.api().get('/api/monitor/ping').set(sheikh.auth).set(app);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const first = (await t.pool.query('SELECT * FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0];
    expect(first).toMatchObject({ platform: 'android', app_version: '1.1.46', notifications_enabled: true });
    await t.api().get('/api/monitor/ping').set(sheikh.auth).set(app);
    const again = (await t.pool.query('SELECT last_seen_at FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0];
    expect(again.last_seen_at.getTime()).toBe(first.last_seen_at.getTime());
    // Turning notifications off is recorded at once.
    await t.api().get('/api/monitor/ping').set(sheikh.auth).set({ ...app, 'X-Notifications': '0' });
    expect((await t.pool.query('SELECT notifications_enabled FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0].notifications_enabled).toBe(false);
  });

  it('a ping does not change the sync fingerprint (presence is not part of any list)', async () => {
    const before = (await t.api().get('/api/sync/state').set(sheikh.auth)).body.version;
    await t.pool.query("UPDATE user_presence SET last_seen_at = NOW() - INTERVAL '5 minutes' WHERE user_id = $1;", [sheikh.id]);
    await t.api().get('/api/monitor/ping').set(sheikh.auth).set(app);
    expect((await t.api().get('/api/sync/state').set(sheikh.auth)).body.version).toBe(before);
  });

  it('admins read presence; the exams manager and a sheikh do not', async () => {
    const res = await t.api().get('/api/monitor/presence').set(sa.auth);
    expect(res.status).toBe(200);
    expect(res.body.presence.find((p: any) => p.userId === sheikh.id)).toMatchObject({ appVersion: '1.1.46', platform: 'android' });
    expect((await t.api().get('/api/monitor/presence').set(admin.auth)).status).toBe(200);
    // Opening the website afterwards keeps the phone app's version on record.
    await t.api().get('/api/monitor/ping').set(sheikh.auth).set({ 'X-App-Platform': 'web', 'X-App-Version': 'web' });
    const after = (await t.api().get('/api/monitor/presence').set(sa.auth)).body.presence.find((p: any) => p.userId === sheikh.id);
    expect(after).toMatchObject({ platform: 'web', androidVersion: '1.1.46' });
    expect(after.androidSeenAt).toBeTruthy();
    expect((await t.api().get('/api/monitor/presence').set(manager.auth)).status).toBe(403);
    expect((await t.api().get('/api/monitor/presence').set(sheikh.auth)).status).toBe(403);
  });
});

describe('test notification', () => {
  it('is recorded as sent, and as received when the phone answers', async () => {
    const res = await t.api().post(`/api/monitor/test-push/${sheikh.id}`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(false); // no push service and no phone in tests: says why
    expect(res.body.reason).toBeTruthy();
    const { test_id: testId } = (await t.pool.query('SELECT test_id FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0];
    // Someone else's answer does not count.
    await t.api().post('/api/monitor/test-ack').set(admin.auth).send({ testId });
    expect((await t.pool.query('SELECT test_ack_at FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0].test_ack_at).toBeNull();
    await t.api().post('/api/monitor/test-ack').set(sheikh.auth).send({ testId });
    expect((await t.pool.query('SELECT test_ack_at FROM user_presence WHERE user_id = $1;', [sheikh.id])).rows[0].test_ack_at).not.toBeNull();
    expect((await t.api().post(`/api/monitor/test-push/${admin.id}`).set(sheikh.auth)).status).toBe(403);
    expect((await t.api().post(`/api/monitor/test-push/${sheikh.id}`).set(manager.auth)).status).toBe(403);
  });
});

describe('client logs', () => {
  it('anyone signed in sends logs; secrets are hidden; only the super admin reads them', async () => {
    const res = await t.api().post('/api/monitor/logs').set(sheikh.auth).set(app).send({
      entries: [
        { level: 'error', kind: 'api', message: 'HTTP 500 on /api/committees', context: { path: '/api/committees', password: 'abc12345', nested: { token: 'x' } } },
        { level: 'warn', kind: 'conflict', message: 'نسخة قديمة', at: new Date().toISOString() },
      ],
    });
    expect(res.status).toBe(201);
    expect((await t.api().get('/api/monitor/logs').set(admin.auth)).status).toBe(403);
    const list = await t.api().get('/api/monitor/logs').set(sa.auth);
    expect(list.status).toBe(200);
    const err = list.body.logs.find((l: any) => l.kind === 'api');
    expect(err).toMatchObject({ userName: 'الشيخ', level: 'error', appVersion: '1.1.46', platform: 'android' });
    expect(err.context.password).toBe('[hidden]');
    expect(err.context.nested.token).toBe('[hidden]');
    const onlyWarn = await t.api().get('/api/monitor/logs?level=warn').set(sa.auth);
    expect(onlyWarn.body.logs.every((l: any) => l.level === 'warn')).toBe(true);
  });

  it('refuses a bad level, an empty batch, or too many entries', async () => {
    expect((await t.api().post('/api/monitor/logs').set(sheikh.auth).send({ entries: [{ level: 'boom', kind: 'x', message: 'y' }] })).status).toBe(400);
    expect((await t.api().post('/api/monitor/logs').set(sheikh.auth).send({ entries: [] })).status).toBe(400);
    const many = Array.from({ length: 51 }, () => ({ level: 'info', kind: 'x', message: 'y' }));
    expect((await t.api().post('/api/monitor/logs').set(sheikh.auth).send({ entries: many })).status).toBe(400);
  });
});
