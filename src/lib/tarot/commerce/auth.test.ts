import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSession, canonicalEmail, startLogin, finishLogin, confirmLogin, loginConfirmation, seal, unseal, verifiedAccount } from './auth.server';
import { digest } from './core.server';
import type { Store } from './store.server';
function memory(): Store {
  const data = new Map<string, { value: unknown; etag: string }>();
  return {
    async read<T>(k: string) { return structuredClone(data.get(k) ?? null) as {value:T;etag:string}|null; },
    async write(k, value, etag) { const old = data.get(k); if (old?.etag !== etag) throw new Error('conflict'); data.set(k, {value: structuredClone(value),etag:String(Number(old?.etag ?? '0')+1)}); },
    conflict: () => true,
  };
}
const secret = 'test-secret-never-production';
const env = { TAROT_AUTH_URL: 'https://auth.example.com', TAROT_AUTH_PUBLIC_KEY: 'public-key' };
const user = { id: '550e8400-e29b-41d4-a716-446655440000', email: 'user@example.com', email_confirmed_at: '2026-12-01T00:00:00Z' };
const req = (name: string, value: string, suffix = '') => new Request(`https://taro.example.com/api/tarot/auth/callback${suffix}`, { headers: { cookie: `${name}=${value}` } });
afterEach(() => vi.unstubAllGlobals());
describe('verified email authentication', () => {
  it('normalizes Gmail aliases to one allowance', () => {
    expect(canonicalEmail(' User.Name+tag@googlemail.com ')).toBe('username@gmail.com');
    expect(verifiedAccount({ ...user, email: 'user.name@gmail.com' }, secret).owner).toBe(verifiedAccount({ ...user, email: 'username+other@googlemail.com' }, secret).owner);
  });
  it('rejects typed email, unconfirmed, anonymous and banned users', () => {
    for (const raw of [{ email: user.email }, { ...user, email_confirmed_at: null }, { ...user, is_anonymous: true }, { ...user, banned_until: '2099-01-01T00:00:00Z' }]) expect(() => verifiedAccount(raw, secret)).toThrow();
  });
  it('encrypts credentials and rejects tampering or another key', () => {
    const token = seal({ access: 'sensitive-token' }, secret);
    expect(token).not.toContain('sensitive-token');
    expect(unseal(token, secret)).toEqual({ access: 'sensitive-token' });
    expect(unseal(token, 'other-secret')).toBeNull();
    expect(unseal(token.slice(0, -4) + 'AAAA', secret)).toBeNull();
  });
  it('never treats an absent or forged session as authenticated', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await accountSession(req('tarot_account_v1', 'forged'), env, secret)).account).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('validates the live issuer user, not token contents', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(user)); vi.stubGlobal('fetch', fetch);
    const session = seal({ access: 'valid-provider-access', refresh: 'valid-refresh-token', expires: Date.now() + 3600000 }, secret);
    expect((await accountSession(req('tarot_account_v1', session), env, secret)).account?.owner).toBe(verifiedAccount(user, secret).owner);
    expect(fetch.mock.calls[0]![0]).toBe('https://auth.example.com/auth/v1/user');
  });
  it('refreshes an expired session and stores only HttpOnly secure cookies', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'a'.repeat(30), refresh_token: 'r'.repeat(30), expires_in: 3600 })).mockResolvedValueOnce(Response.json(user)); vi.stubGlobal('fetch', fetch);
    const session = seal({ access: 'old', refresh: 'refresh-token', expires: 0 }, secret);
    const result = await accountSession(req('tarot_account_v1', session), env, secret);
    expect(result.account?.email).toBe(user.email);
    expect(result.cookies[0]).toContain('HttpOnly; SameSite=Lax; Secure');
    expect(fetch.mock.calls[0]![0]).toContain('grant_type=refresh_token');
  });
  it('denies a revoked provider session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    const session = seal({ access: 'revoked-access', refresh: 'old-refresh', expires: Date.now() + 3600000 }, secret);
    expect((await accountSession(req('tarot_account_v1', session), env, secret)).account).toBeNull();
  });
  it('rejects missing and expired server flows without provider calls', async () => {
    const store = memory(); const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const flow = 'a'.repeat(64);
    await store.write(`authflow/${digest(secret, flow)}`, { used: false, expires: 0, sealed: '' });
    await expect(finishLogin(req('', '', `?code=code&flow=${flow}`), env, secret, store)).rejects.toThrow();
    await expect(finishLogin(req('', '', '?code=code'), env, secret, store)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects issuer email mismatches even with a valid server flow', async () => {
    const store = memory(); const flow = 'b'.repeat(64);
    await store.write(`authflow/${digest(secret, flow)}`, { used: false, expires: Date.now() + 100000, sealed: seal({ verifier: 'secret-verifier', email: 'attacker@example.com', expires: Date.now() + 100000 }, secret) });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'a'.repeat(30), refresh_token: 'r'.repeat(30), expires_in: 3600 })).mockResolvedValueOnce(Response.json(user)); vi.stubGlobal('fetch', fetch);
    await expect(finishLogin(req('', '', `?code=code&flow=${flow}`), env, secret, store)).rejects.toThrow('Email mismatch');
    expect(JSON.parse(fetch.mock.calls[0]![1].body).code_verifier).toBe('secret-verifier');
  });
  it('finishes in another browser without initiating cookies, confirms email and keeps previous usage', async () => {
    const store = memory(); const visitor = digest(secret, 'old-browser');
    await store.write(`quota/${visitor}`, { free: ['old1','old2','old3'], recent: [] });
    const tokens = { access_token: 'a'.repeat(30), refresh_token: 'r'.repeat(30), expires_in: 3600 };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(tokens)).mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json(user)); vi.stubGlobal('fetch', fetch);
    await startLogin(new Request('https://taro.example.com/api/tarot/auth/start'), env, secret, store, digest(secret,'network'), user.email, visitor);
    const redirect = new URL(String(fetch.mock.calls[0]![0])).searchParams.get('redirect_to')!;
    const callback = new Request(`${redirect}&code=provider-code`); // new browser: no cookie at all
    const cookies = await finishLogin(callback, env, secret, store);
    expect(cookies.join(';')).not.toContain('tarot_account_v1=');
    const confirmation = new Request('https://taro.example.com/api/tarot/auth/confirm', { headers: {cookie: cookies[0]!.split(';')[0]!} });
    const html = loginConfirmation(confirmation, secret);
    expect(html).toContain(user.email);
    const csrf = html.match(/name="csrf" value="([a-f0-9]+)"/)![1]!;
    await expect(confirmLogin(confirmation, env, secret, store, 'forged')).rejects.toThrow();
    const issued = await confirmLogin(confirmation, env, secret, store, csrf);
    const account = (await accountSession(req('tarot_account_v1', issued[0]!.split(';')[0]!.split('=')[1]!), env, secret)).account;
    expect(account?.email).toBe(user.email);
    expect((await store.read<{free:string[]}>(`quota/${account!.owner}`))!.value.free).toHaveLength(3);
    await expect(finishLogin(callback, env, secret, store)).rejects.toThrow('Login expired');
    fetch.mockResolvedValue(Response.json(user));
    await expect(confirmLogin(confirmation, env, secret, store, csrf)).rejects.toThrow('Confirmation already used');
  });
  it('allows only one concurrent callback to claim the server verifier', async () => {
    const store = memory(); const flow = 'c'.repeat(64);
    await store.write(`authflow/${digest(secret,flow)}`, {used:false,expires:Date.now()+100000,sealed:seal({verifier:'verifier',email:user.email,expires:Date.now()+100000},secret)});
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'a'.repeat(30), refresh_token:'r'.repeat(30), expires_in:3600 })).mockResolvedValueOnce(Response.json(user)); vi.stubGlobal('fetch',fetch);
    const results = await Promise.allSettled([1,2].map(() => finishLogin(req('','',`?flow=${flow}&code=code`),env,secret,store)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
