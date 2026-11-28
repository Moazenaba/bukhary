import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../server/db.ts';
import { loadConfig } from '../server/config.ts';
import { defaultMigrationsDir, migrate } from '../server/migrate.ts';
import { recreateDatabase, testEnv } from './helpers.ts';

// Migration 028 gives a job in committee_staff to everyone who is on a committee only by the account's list of
// committees, and never takes a committee away from anyone who sees it.
const DB = (process.env.TEST_DATABASE_URL || 'postgresql://postgres@localhost:55432/bukhari_test').replace(/\/([^/]+)$/, '/$1_m028');
let pool: ReturnType<typeof createPool>;

beforeAll(async () => {
  await recreateDatabase(DB);
  pool = createPool(loadConfig(testEnv(DB)));
  // The schema as released before 028.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const f of fs.readdirSync(defaultMigrationsDir())) {
    if (/^\d{3}_/.test(f) && f < '028_') fs.copyFileSync(path.join(defaultMigrationsDir(), f), path.join(dir, f));
  }
  await migrate(pool, dir);
  await pool.query(`INSERT INTO courses (id, name, status) VALUES ('co', 'دورة', 'active');`);
  const committee = (id: string, n: number, lifecycle: string) =>
    pool.query(`INSERT INTO committees (id, committee_number, committee_name, course_id, lifecycle) VALUES ($1, $2, 'لجنة', 'co', $3);`, [id, n, lifecycle]);
  const user = (id: string, role: string, status: string, committees: string[], created: string) =>
    pool.query(
      `INSERT INTO app_users (id, name, phone, role, status, assigned_committee_ids, created_at, data)
       VALUES ($1::text, $1::text, $1::text, $2, $3, $4::jsonb, $5, '{}'::jsonb);`,
      [id, role, status, JSON.stringify(committees), created]
    );
  await committee('live', 1, 'active');
  await committee('owned', 2, 'active');
  await committee('draft', 3, 'draft');
  await user('head-old', 'committee_head', 'approved', ['live', 'owned'], '2025-01-01');
  await user('head-new', 'committee_head', 'approved', ['live'], '2025-06-01');
  await user('sheikh', 'sheikh', 'approved', ['live', 'draft'], '2025-02-01');
  await user('pending', 'sheikh', 'pending', ['live'], '2025-02-01');
  await user('ended', 'sheikh', 'approved', ['live'], '2025-02-01');
  // 'owned' already has an owner and 'ended' was removed from 'live' on purpose: both stay as they are.
  await pool.query(
    `INSERT INTO committee_staff (id, committee_id, user_id, role, status, notified_at, assigned_by_name)
     VALUES ('s-owner', 'owned', 'head-new', 'owner', 'active', NOW(), 'x'), ('s-ended', 'live', 'ended', 'observer', 'removed', NOW(), 'x');`
  );
  await migrate(pool);
});
afterAll(async () => {
  await pool.end();
});

const jobs = async () =>
  (await pool.query(`SELECT committee_id, user_id, role, status, notified_at IS NOT NULL AS told FROM committee_staff WHERE id NOT IN ('s-owner', 's-ended') ORDER BY committee_id, user_id;`)).rows;

describe('migration 028', () => {
  it('the longest-standing head becomes the owner of a committee with none; everyone else an observer', async () => {
    const rows = await jobs();
    expect(rows.find((r) => r.committee_id === 'live' && r.role === 'owner')?.user_id).toBe('head-old');
    expect(rows.filter((r) => r.committee_id === 'live' && r.role === 'owner').length).toBe(1);
    expect(rows.find((r) => r.committee_id === 'live' && r.user_id === 'head-new')?.role).toBe('observer');
  });

  it('a committee that already has an owner keeps it (the head on it becomes an observer)', async () => {
    const rows = await jobs();
    expect(rows.find((r) => r.committee_id === 'owned' && r.user_id === 'head-old')).toMatchObject({ role: 'observer', status: 'active' });
    const { rows: owners } = await pool.query(`SELECT user_id FROM committee_staff WHERE committee_id = 'owned' AND role = 'owner' AND status = 'active';`);
    expect(owners.map((o) => o.user_id)).toEqual(['head-new']);
  });

  it('a person with an ended job, or an account not approved yet, gets nothing', async () => {
    const { rows } = await pool.query(`SELECT user_id, status FROM committee_staff WHERE user_id IN ('ended', 'pending');`);
    expect(rows).toEqual([{ user_id: 'ended', status: 'removed' }]);
  });

  it('nobody is told again for a committee members already see, and a draft one waits for activation', async () => {
    const rows = await jobs();
    expect(rows.filter((r) => r.committee_id === 'live').every((r) => r.told)).toBe(true);
    expect(rows.find((r) => r.committee_id === 'draft' && r.user_id === 'sheikh')).toMatchObject({ role: 'observer', told: false });
  });

  it('the account list follows the jobs: committees members see stay, a draft one is held', async () => {
    const { rows } = await pool.query(`SELECT id, assigned_committee_ids AS ids FROM app_users WHERE id IN ('head-old', 'sheikh', 'pending') ORDER BY id;`);
    const by = Object.fromEntries(rows.map((r) => [r.id, [...r.ids].sort()]));
    expect(by['head-old']).toEqual(['live', 'owned']);
    expect(by.sheikh).toEqual(['live']);
    // Not approved yet: untouched.
    expect(by.pending).toEqual(['live']);
  });

  it('running it again changes nothing', async () => {
    const before = await jobs();
    const sql = fs.readFileSync(path.join(defaultMigrationsDir(), '028_staff_backfill.sql'), 'utf8');
    await pool.query(sql);
    expect(await jobs()).toEqual(before);
  });
});
