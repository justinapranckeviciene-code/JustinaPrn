// Isolated preview fixtures. They never send email or authenticate a real user.
type Env = Record<string, string | undefined>;
export const qaAuthEnabled = (env: Env) => env['VERCEL_ENV'] !== 'production' && env['TAROT_QA'] === 'true' && env['TAROT_QA_AUTH_MOCK'] === 'true';
export const QA_EMAIL = 'qa@taro.invalid';
const access = 'qa-access-token-not-a-real-account';
const refresh = 'qa-refresh-token-not-a-real-account';
export function qaAuthRequest(path: string, body: unknown, token?: string) {
  const data = (body ?? {}) as Record<string, unknown>;
  if (path.startsWith('otp?') && data['email'] === QA_EMAIL) return {};
  if (path === 'token?grant_type=pkce' && data['auth_code'] === 'qa-code') return { access_token: access, refresh_token: refresh, expires_in: 3600 };
  if (path === 'token?grant_type=refresh_token' && data['refresh_token'] === refresh) return { access_token: access, refresh_token: refresh, expires_in: 3600 };
  if (path === 'user' && token === access) return { id: '550e8400-e29b-41d4-a716-446655440000', email: QA_EMAIL, email_confirmed_at: '2026-12-01T00:00:00Z' };
  throw new Error('Preview accepts only the synthetic test account');
}
