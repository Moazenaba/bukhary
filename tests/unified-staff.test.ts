import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { committeeBody, createUser, seedCourse, setupApp, userWithToken, type TestApp } from './helpers.ts';

// One place says who is on a committee: committee_staff. The older ways of putting someone on a committee (the
// account's list of committees) are written as jobs there (docs/PLAN_UNIFY_STAFF.md, phase 1).

let t: TestApp;
let admin: Awaited<ReturnType<typeof userWithToken>>;
let n = 100;

beforeAll(async () => {
  t = await setupApp();
  await seedCourse(t.pool);
  admin = await userWithToken(t, { role: 'super_admin' });
});
afterAll(async () => {
  await t.pool.end();
});

const committee = async (lifecycle = 'active') => {
  const res = await t.api().post('/api/committees').set(admin.auth).send(committeeBody({ committeeNumber: ++n }));
  expect(res.status).toBe(200);
  await t.pool.query(`UPDATE committees SET lifecycle = $2 WHERE id = $1;`, [res.body.committee.id, lifecycle]);
  return res.body.committee as any;
};
const jobs = async (userId: string, committeeId: string) =>
  (await t.pool.query(`SELECT role, status, notified_at FROM committee_staff WHERE user_id = $1 AND committee_id = $2 ORDER BY created_at;`, [userId, committeeId])).rows;
const save = (u: { id: string; phone: string }, body: Record<string, unknown>) =>
  t.api().post('/api/users').set(admin.auth).send({ id: u.id, name: 'اسم', phone: u.phone, ...body });

describe('the account list of committees becomes jobs', () => {
  it('putting a sheikh on a committee makes them an observer there, and taking them off ends it', async () => {
    const c = await committee();
    const u = await createUser(t.pool, { role: 'sheikh', name: 'شيخ' });
    expect((await save(u, { assignedCommitteeIds: [c.id] })).status).toBe(200);
    expect(await jobs(u.id, c.id)).toMatchObject([{ role: 'observer', status: 'active' }]);
    // The person is told once (the job's notice), not twice.
    const told = (await t.pool.query(`SELECT title FROM notifications WHERE target_user_id = $1;`, [u.id])).rows.map((r) => r.title as string);
    expect(told.filter((x) => x.includes('تم تحديث اللجان المسندة'))).toEqual([]);
    expect(told.length).toBeGreaterThan(0);

    expect((await save(u, { assignedCommitteeIds: [] })).status).toBe(200);
    expect(await jobs(u.id, c.id)).toMatchObject([{ role: 'observer', status: 'removed' }]);
  });

  it('a committee head on a committee with no owner becomes its owner; on one that has an owner, an observer', async () => {
    const a = await committee();
    const b = await committee();
    const head = await createUser(t.pool, { role: 'committee_head', name: 'رئيس' });
    const second = await createUser(t.pool, { role: 'committee_head', name: 'رئيس ثان' });
    await save(head, { assignedCommitteeIds: [a.id, b.id] });
    expect(await jobs(head.id, a.id)).toMatchObject([{ role: 'owner', status: 'active' }]);
    await save(second, { assignedCommitteeIds: [a.id] });
    expect(await jobs(second.id, a.id)).toMatchObject([{ role: 'observer', status: 'active' }]);
  });

  it('a committee that is still a draft holds the person: a job exists, no notice yet, and it is not in their scope', async () => {
    const c = await committee('draft');
    const u = await createUser(t.pool, { role: 'sheikh', name: 'منتظر' });
    expect((await save(u, { assignedCommitteeIds: [c.id] })).status).toBe(200);
    const rows = await jobs(u.id, c.id);
    expect(rows).toMatchObject([{ role: 'observer', status: 'active' }]);
    expect(rows[0].notified_at).toBeNull();
    const me = (await t.pool.query(`SELECT assigned_committee_ids FROM app_users WHERE id = $1;`, [u.id])).rows[0];
    expect(me.assigned_committee_ids).toEqual([]);
  });

  it('saving again changes nothing and adds no second job', async () => {
    const c = await committee();
    const u = await createUser(t.pool, { role: 'sheikh', name: 'ثابت' });
    await save(u, { assignedCommitteeIds: [c.id] });
    await save(u, { assignedCommitteeIds: [c.id] });
    expect((await jobs(u.id, c.id)).length).toBe(1);
  });

  it('approving a join request with committees gives the jobs', async () => {
    const c = await committee();
    const u = await createUser(t.pool, { role: 'sheikh', status: 'pending', name: 'متقدم' });
    expect((await save(u, { status: 'approved', assignedCommitteeIds: [c.id] })).status).toBe(200);
    expect(await jobs(u.id, c.id)).toMatchObject([{ role: 'observer', status: 'active' }]);
  });

  it('an account that is not approved gets no job (it gets them when it is approved)', async () => {
    const c = await committee();
    const u = await createUser(t.pool, { role: 'sheikh', status: 'pending', name: 'معلّق' });
    await save(u, { assignedCommitteeIds: [c.id] });
    expect(await jobs(u.id, c.id)).toEqual([]);
    await save(u, { status: 'approved', assignedCommitteeIds: [c.id] });
    expect(await jobs(u.id, c.id)).toMatchObject([{ role: 'observer', status: 'active' }]);
  });

  it('a committee that did not change is left alone: other jobs of the person stay', async () => {
    const c = await committee();
    const other = await committee();
    const u = await createUser(t.pool, { role: 'sheikh', name: 'متعدد' });
    await save(u, { assignedCommitteeIds: [c.id, other.id] });
    await save(u, { assignedCommitteeIds: [c.id] });
    expect(await jobs(u.id, c.id)).toMatchObject([{ status: 'active' }]);
    expect(await jobs(u.id, other.id)).toMatchObject([{ status: 'removed' }]);
  });
});

describe('the team of a committee, as each person may see it', () => {
  it('admins see everyone, held jobs included; members see their own kind from «active» on; only the owner has a phone', async () => {
    const owner = await userWithToken(t, { role: 'committee_head', name: 'شيخ اللجنة', phone: '01011112222' });
    const obs = await userWithToken(t, { role: 'sheikh', name: 'مراقب' });
    const cer = await userWithToken(t, { role: 'sheikh', name: 'شيخ حفل' });
    const res = await t.api().post('/api/committees').set(admin.auth).send(committeeBody({ committeeNumber: ++n, ownerUserId: owner.id }));
    const id = res.body.committee.id as string;
    await t.pool.query(`UPDATE committees SET lifecycle = 'active' WHERE id = $1;`, [id]);
    const add = (u: { id: string }, role: string) => t.api().post(`/api/committees/${id}/staff`).set(admin.auth).send({ userId: u.id, role, confirmConflicts: true });
    expect((await add(obs, 'observer')).status).toBe(201);
    expect((await add(cer, 'ceremony_sheikh')).status).toBe(201);
    const team = async (u: { auth: Record<string, string> }) =>
      ((await t.api().get(`/api/committees/${id}`).set(u.auth)).body.committee.team as any[]).map((m) => `${m.role}:${m.name}${m.phone ? ':' + m.phone : ''}`);

    expect(await team(admin)).toEqual(['owner:شيخ اللجنة:01011112222', 'observer:مراقب', 'ceremony_sheikh:شيخ حفل']);
    expect(await team(owner)).toEqual(['owner:شيخ اللجنة:01011112222', 'observer:مراقب', 'ceremony_sheikh:شيخ حفل']);
    // An observer sees the owner and the observers, not the ceremony's sheikhs.
    expect(await team(obs)).toEqual(['owner:شيخ اللجنة:01011112222', 'observer:مراقب']);
    // A ceremony sheikh sees the owner and the ceremony's sheikhs, not the observers.
    expect(await team(cer)).toEqual(['owner:شيخ اللجنة:01011112222', 'ceremony_sheikh:شيخ حفل']);

    // The older `staff` list (owner as committee head, observers as sheikhs) still says the same for old apps.
    const old = (await t.api().get(`/api/committees/${id}`).set(admin.auth)).body.committee.staff as any[];
    expect(old.map((p) => `${p.role}:${p.name}`)).toEqual(['committee_head:شيخ اللجنة', 'sheikh:مراقب']);
  });

  it('a committee members cannot see yet shows its team to admins only', async () => {
    const draft = await committee('draft');
    const u = await createUser(t.pool, { role: 'sheikh', name: 'مبكّر' });
    await save(u, { assignedCommitteeIds: [draft.id] });
    const asAdmin = (await t.api().get(`/api/committees/${draft.id}`).set(admin.auth)).body.committee;
    expect(asAdmin.team.map((m: any) => `${m.role}:${m.name}`)).toContain('observer:اسم');
    expect(asAdmin.team.find((m: any) => m.name === 'اسم')).toMatchObject({ told: false });
  });
});
