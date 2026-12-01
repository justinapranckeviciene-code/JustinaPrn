import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seal, verifiedAccount } from './auth.server';
import { digest, type Order } from './core.server';
const records = vi.hoisted(() => new Map<string, { value: unknown; etag: string }>());
vi.mock('./store.server', async () => {
  const actual = await vi.importActual<typeof import('./store.server')>('./store.server');
  return { ...actual, commerceStore: () => ({
    read: async (key: string) => structuredClone(records.get(key) ?? null),
    write: async (key: string, value: unknown, etag?: string) => {
      const old = records.get(key); if (old?.etag !== etag) throw new Error('conflict');
      records.set(key, { value: structuredClone(value), etag: String(Number(old?.etag ?? '0') + 1) });
    }, conflict: () => true,
  }) };
});
import { commerceHttp } from './http.server';
const secret = 'http-test-secret';
const user = { id: '550e8400-e29b-41d4-a716-446655440000', email: 'user@example.com', email_confirmed_at: '2026-12-01T00:00:00Z' };
const input = { question: 'Ar verta keisti darbą?', cards: [{ id: 'major-0' }, { id: 'major-1' }, { id: 'major-2' }] };
function request(path: string, body?: unknown, cookie = '', ip = '192.0.2.1') {
  return new Request(`https://taro.example.com/api/tarot/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { origin: 'https://taro.example.com', 'content-type': 'application/json', 'x-forwarded-for': ip, cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const signedIn = () => `tarot_account_v1=${seal({ access: 'a'.repeat(30), refresh: 'r'.repeat(30), expires: Date.now() + 3600000 }, secret)}`;
beforeEach(() => {
  records.clear();
  for (const [k, v] of Object.entries({ VERCEL_ENV: 'preview', TAROT_QA: 'true', TAROT_ACCOUNT_AUTH: 'true', TAROT_IDENTITY_SECRET: secret, TAROT_STRIPE_WEBHOOK_SECRET: 'test-hook', BLOB_READ_WRITE_TOKEN: 'test-blob', TAROT_AUTH_URL: 'https://auth.example.com', TAROT_AUTH_PUBLIC_KEY: 'public' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json(user)));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('account-only order HTTP boundary', () => {
  it('refuses anonymous orders even with a claimed email and signedIn flag', async () => {
    const r = await commerceHttp(request('orders', { requestId: crypto.randomUUID(), input, email: user.email, signedIn: true }));
    expect(r?.status).toBe(401); expect(records.size).toBe(0);
    const a = await (await commerceHttp(request('access')))!.json();
    expect(a).toMatchObject({ authRequired: true, signedIn: false, remaining: 0 });
  });
  it('keeps the allowance at zero after both network and visitor changes', async () => {
    for (let n = 0; n < 4; n++) {
      const r = await commerceHttp(request('orders', { requestId: crypto.randomUUID(), input }, signedIn(), `192.0.2.${n + 1}`));
      expect(r?.status).toBe(200);
      expect((await r!.json()).state).toBe(n < 3 ? 'done' : 'payment');
    }
    const a = await (await commerceHttp(request('access', undefined, signedIn(), '198.51.100.25')))!.json();
    expect(a).toMatchObject({ signedIn: true, remaining: 0 });
  });
  it('cannot read another account order using its id', async () => {
    const id = digest(secret, 'foreign-order');
    const order: Order = { id, owner: digest(secret, 'foreign-user'), input, created: Date.now(), state: 'payment', attempt: 0 };
    records.set(`order/${id}`, { value: order, etag: '1' });
    expect((await commerceHttp(request(`orders/${id}`, undefined, signedIn())))?.status).toBe(404);
  });
  it('preserves legacy browser access to a paid cached answer without login', async () => {
    const visitor = crypto.randomUUID(); const owner = digest(secret, `visitor:${visitor}`);
    const id = digest(secret, 'legacy-paid-order');
    records.set(`order/${id}`, { value: { id, owner, input, created: Date.now(), state: 'done', session: 'cs_legacy', attempt: 1, result: { ok: true, reading: { direct: 'Taip.' } } }, etag: '1' });
    const cookie = `tarot_visitor_v1=${visitor}.${digest(secret, `visitor:${visitor}`)}`;
    const r = await commerceHttp(request(`orders/${id}`, undefined, cookie));
    expect(r?.status).toBe(200); expect((await r!.json()).paid).toBe(true);
  });
  it('derives quota from issuer-confirmed email rather than a request field', async () => {
    const owner = verifiedAccount(user, secret).owner;
    await commerceHttp(request('orders', { requestId: crypto.randomUUID(), input }, signedIn()));
    expect(records.get(`quota/${owner}`)).toBeDefined();
  });
  it('renders an HTML confirmation whose referrer policy preserves native form Origin', async () => {
    const csrf = 'a'.repeat(64);
    const cookie = `tarot_login_confirm_v1=${seal({ session: { access: 'a'.repeat(30), refresh: 'r'.repeat(30), expires: Date.now()+3600000 }, email: user.email, csrf, expires: Date.now()+600000 }, secret)}`;
    const page = await commerceHttp(request('auth/confirm', undefined, cookie));
    expect(page?.headers.get('content-type')).toContain('text/html');
    expect(page?.headers.get('referrer-policy')).toBe('same-origin');
    expect(await page?.text()).toContain('TĘSTI Į TARO');
    const submit = (origin: string, value: string) => new Request('https://taro.example.com/api/tarot/auth/confirm', { method: 'POST', headers: {origin, cookie, 'content-type':'application/x-www-form-urlencoded', 'x-forwarded-for':'192.0.2.1'}, body: `csrf=${value}` });
    const blocked = await commerceHttp(submit('null',csrf));
    expect(blocked?.status).toBe(403);
    expect(blocked?.headers.get('content-type')).toContain('text/html');
    expect(await blocked?.text()).toContain('ATIDARYTI PATVIRTINIMĄ');
    expect((await commerceHttp(submit('https://foreign.example',csrf)))?.status).toBe(403);
    const result = await commerceHttp(submit('https://taro.example.com',csrf));
    expect(result?.status).toBe(303);
    expect(result?.headers.get('location')).toBe('/?login=success');
    expect(result?.headers.getSetCookie().join(';')).toContain('tarot_account_v1=');
  });
});
