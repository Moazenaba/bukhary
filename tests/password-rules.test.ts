import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupApp, userWithToken, type TestApp } from './helpers.ts';

// Passwords: any symbol is fine; letters and digits are needed, Arabic-Indic digits count as digits; a refused
// value says why in Arabic instead of a generic «invalid input».
let t: TestApp;
let admin: Awaited<ReturnType<typeof userWithToken>>;
let n = 0;
beforeAll(async () => {
  t = await setupApp();
  admin = await userWithToken(t, { role: 'super_admin' });
});
afterAll(async () => {
  await t.pool.end();
});
const create = (password: string) =>
  t.api().post('/api/users').set(admin.auth)
    .send({ id: `pw-${++n}`, name: 'شيخ', phone: `0512${String(n).padStart(6, '0')}`, password, role: 'sheikh', status: 'approved' });

describe('password rules', () => {
  it('symbols, spaces and Arabic letters are accepted, and the person can sign in with them', async () => {
    for (const pw of ['Abc12345!', 'Ab#c&1+2%3', 'Ab"c\\\\12 $5', 'كلمة123سر!']) {
      const res = await create(pw);
      expect(res.status).toBe(200);
      const login = await t.api().post('/api/auth/login').send({ identifier: res.body.user.phone, password: pw });
      expect(login.status).toBe(200);
    }
  });

  it('Arabic-Indic digits count as digits', async () => {
    expect((await create('شيخمحمد١٢٣')).status).toBe(200);
  });

  it('a refused password says why, in Arabic', async () => {
    const short = await create('Ab1!');
    expect(short.status).toBe(400);
    expect(short.body.message).toBe('كلمة المرور يجب ألا تقل عن 8 أحرف');
    const noDigit = await create('Abcdefgh!');
    expect(noDigit.body.message).toBe('كلمة المرور يجب أن تحتوي على حروف وأرقام');
  });
});
