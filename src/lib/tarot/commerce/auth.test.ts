import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSession, canonicalEmail, finishLogin, seal, unseal, verifiedAccount } from './auth.server';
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
  it('rejects missing and expired PKCE state without provider calls', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(finishLogin(req('tarot_login_v1', seal({ verifier: 'v', email: user.email, expires: 0 }, secret), '?code=code'), env, secret)).rejects.toThrow();
    await expect(finishLogin(req('tarot_login_v1', 'bad', '?code=code'), env, secret)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('binds the login callback to the requested email and PKCE verifier', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'a'.repeat(30), refresh_token: 'r'.repeat(30), expires_in: 3600 })).mockResolvedValueOnce(Response.json(user)); vi.stubGlobal('fetch', fetch);
    const pending = seal({ verifier: 'secret-verifier', email: 'attacker@example.com', expires: Date.now() + 100000 }, secret);
    await expect(finishLogin(req('tarot_login_v1', pending, '?code=code'), env, secret)).rejects.toThrow('Email mismatch');
    expect(JSON.parse(fetch.mock.calls[0]![1].body).code_verifier).toBe('secret-verifier');
  });
});
