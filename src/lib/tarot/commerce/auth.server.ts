import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { digest, same, carryLegacyQuota } from './core.server';
import { change, type Store } from './store.server';

import { gmailEnabled, sendGmailCode } from './gmail.server';
import { qaAuthEnabled, qaAuthRequest } from './qa-auth.server';

type Env = Record<string, string | undefined>;
const SESSION = 'tarot_account_v1';
const PENDING = 'tarot_login_v1';
const STAGED = 'tarot_login_confirm_v1';
const Email = z.string().trim().email().max(254);
const Tokens = z.object({ access_token: z.string().min(20).max(8192), refresh_token: z.string().min(10).max(1024), expires_in: z.number().positive() });
type Session = { access: string; refresh: string; expires: number };
export const authEnabled = (env: Env) => env['TAROT_ACCOUNT_AUTH'] === 'true';

export function canonicalEmail(value: string) {
  const [local, rawDomain] = Email.parse(value).toLowerCase().split('@');
  const domain = rawDomain === 'googlemail.com' ? 'gmail.com' : rawDomain;
  // Gmail delivers dotted and +tag aliases to the same inbox.
  return domain === 'gmail.com' ? `${local!.split('+')[0]!.replaceAll('.', '')}@gmail.com` : `${local}@${domain}`;
}
export function seal(value: unknown, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(`tarot-auth:${secret}`).digest(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}
export function unseal<T>(value: string, secret: string): T | null {
  try {
    if (value.length > 16000) return null;
    const b = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(`tarot-auth:${secret}`).digest(), b.subarray(0, 12));
    cipher.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString()) as T;
  } catch { return null; }
}
function cookieValue(req: Request, name: string) {
  return req.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
}
function cookie(req: Request, name: string, value: string, maxAge: number) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${new URL(req.url).protocol === 'https:' ? '; Secure' : ''}`;
}
export async function authRequest(env: Env, path: string, body?: unknown, token?: string) {
  if (qaAuthEnabled(env)) return qaAuthRequest(path, body, token);
  const root = env['TAROT_AUTH_URL'];
  const key = env['TAROT_AUTH_PUBLIC_KEY'];
  if (!root || !key || new URL(root).protocol !== 'https:') throw new Error('Auth configuration missing');
  const response = await fetch(`${root}/auth/v1/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { apikey: key, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000), cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) throw new Error('Email authentication unavailable');
  return response.json();
}
export function verifiedAccount(raw: unknown, secret: string) {
  const u = z.object({ id: z.string().uuid(), email: Email, email_confirmed_at: z.string().min(10), is_anonymous: z.boolean().optional(), banned_until: z.string().nullable().optional() }).parse(raw);
  if (u.is_anonymous || (u.banned_until && Date.parse(u.banned_until) > Date.now())) throw new Error('Email is not verified');
  const email = canonicalEmail(u.email);
  return { owner: digest(secret, `verified-email:${email}`), email, masked: `${u.email.slice(0, 2)}…@${u.email.split('@')[1]}` };
}
export async function accountSession(req: Request, env: Env, secret: string, store?: Store) {
  const empty = { account: null, cookies: [] as string[] };
  const raw = cookieValue(req, SESSION);
  if (!raw) return empty;
  const local = unseal<{kind?:string;id?:string}>(raw,secret);
  if (local?.kind === 'gmail') {
    if (!store || !local.id || !/^[a-f0-9]{64}$/.test(local.id)) return empty;
    try {
      const saved = await store.read<MailSession>(`authsession/${digest(secret,local.id)}`);
      if (!saved || saved.value.revoked || saved.value.expires < Date.now()) return {account:null,cookies:[cookie(req,SESSION,'',0)]};
      const identity = unseal<{email:string}>(saved.value.sealed,secret);
      if (!identity) return empty;
      return {account:emailAccount(identity.email,secret),cookies:[]};
    } catch { return empty; }
  }
  const session = unseal<Session>(raw, secret);
  if (!session || typeof session.access !== 'string' || typeof session.refresh !== 'string' || !Number.isFinite(session.expires)) return empty;
  const cookies: string[] = [];
  try {
    if (session.expires <= Date.now() + 30000) {
      const t = Tokens.parse(await authRequest(env, 'token?grant_type=refresh_token', { refresh_token: session.refresh }));
      session.access = t.access_token; session.refresh = t.refresh_token; session.expires = Date.now() + t.expires_in * 1000;
      cookies.push(cookie(req, SESSION, seal(session, secret), 2592000));
    }
    // Validate with the issuer on every request. Never trust a client email or decoded JWT.
    return { account: verifiedAccount(await authRequest(env, 'user', undefined, session.access), secret), cookies };
  } catch { return { account: null, cookies: [cookie(req, SESSION, '', 0)] }; }
}
export async function startLogin(req: Request, env: Env, secret: string, store: Store, network: string, email: string, visitor?: string) {
  const address = Email.parse(email).toLowerCase();
  const now = Date.now();
  for (const [subject, max, window] of [[network, 5, 3600000], [digest(secret, `login-email:${canonicalEmail(address)}`), 1, 60000]] as const) {
    const allowed = await change<{ times: number[] }, boolean>(store, `authrate/${subject}`, () => ({ times: [] }), r => {
      r.times = r.times.filter(t => t > now - window);
      if (r.times.length >= max) return false;
      r.times.push(now); return true;
    });
    if (!allowed) throw new Error('Login rate limit');
  }
  const direct = gmailEnabled(env);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const flow = randomBytes(32).toString('hex');
  const initiator = randomBytes(32).toString('hex');
  const expires = now + (direct ? 600000 : 3600000);
  const directCode = direct ? String(randomInt(10000000,100000000)) : null;
  const record: Flow = { used:false,expires,sealed: direct ? '' : seal({verifier,email:canonicalEmail(address),visitor,expires},secret),
    bridge:{initiator:digest(secret,initiator),attempts:0,claimed:false}, ...(direct?{direct:true}:{}) };
  if (directCode) {
    record.bridge!.expires=expires;
    record.bridge!.codeHash=digest(secret,`handoff:${flow}:${directCode}`);
    record.bridge!.sealed=seal({email:address,visitor,expires},secret);
  }
  const key=`authflow/${digest(secret,flow)}`;
  await store.write(key,record);
  try {
    if (directCode) await sendGmailCode(env,address,directCode,flow);
    else {
      const redirect = `${new URL(req.url).origin}/api/tarot/auth/callback?flow=${flow}`;
      await authRequest(env,`otp?redirect_to=${encodeURIComponent(redirect)}`,{email:address,create_user:true,code_challenge:challenge,code_challenge_method:'s256'});
    }
  } catch (e) {
    await change<Flow,void>(store,key,()=>record,f=>{f.used=true;f.sealed='';if(f.bridge){f.bridge.claimed=true;f.bridge.sealed='';f.bridge.codeHash='';}});
    throw e;
  }
  return cookie(req,PENDING,seal({flow,initiator,expires},secret),direct?600:3600);
}
type Bridge = { initiator: string; attempts: number; claimed: boolean; codeHash?: string; sealed?: string; expires?: number };
type MailSession = {sealed:string;expires:number;revoked:boolean};
function emailAccount(value: string, secret: string) {
  const raw=Email.parse(value),email=canonicalEmail(raw);
  return {owner:digest(secret,`verified-email:${email}`),email,masked:`${raw.slice(0,2)}…@${raw.split('@')[1]}`};
}
type Flow = { direct?:boolean; used: boolean; expires: number; sealed: string; bridge?: Bridge };
type Staged = { session: Session; email: string; csrf: string; expires: number; visitor?: string; flow?: string; handoffCode?: string };
type Pending = { flow: string; initiator: string; expires: number };
function pendingLogin(req: Request, secret: string) {
  const p = unseal<Pending>(cookieValue(req, PENDING), secret);
  return p && p.expires > Date.now() && /^[a-f0-9]{64}$/.test(p.flow) && /^[a-f0-9]{64}$/.test(p.initiator) ? p : null;
}
export function qaEmailLink(req: Request, env: Env, secret: string) {
  if (!qaAuthEnabled(env)) throw new Error('Preview only');
  const pending = pendingLogin(req, secret);
  if (!pending) throw new Error('Start the test first');
  return `/api/tarot/auth/callback?flow=${pending.flow}&code=qa-code`;
}
export const loginPending = (req: Request, secret: string) => Boolean(pendingLogin(req, secret));
export async function finishLogin(req: Request, env: Env, secret: string, store: Store) {
  const url = new URL(req.url);
  const flow = url.searchParams.get('flow');
  const code = url.searchParams.get('code');
  if (!flow || !/^[a-f0-9]{64}$/.test(flow) || !code || code.length > 2048) throw new Error('Login expired');
  const key = `authflow/${digest(secret, flow)}`;
  const snapshot = await store.read<Flow>(key);
  if (!snapshot || snapshot.value.direct || snapshot.value.used || snapshot.value.expires < Date.now()) throw new Error('Login expired');
  const pending = unseal<{ verifier: string; email: string; expires: number; visitor?: string }>(snapshot.value.sealed, secret);
  if (!pending || pending.expires < Date.now()) throw new Error('Login expired');
  const claimed = await change<Flow, boolean>(store, key, () => snapshot.value, f => {
    if (f.used || f.expires < Date.now()) return false;
    f.used = true; f.sealed = ''; return true;
  });
  if (!claimed) throw new Error('Login already used');
  const t = Tokens.parse(await authRequest(env, 'token?grant_type=pkce', { auth_code: code, code_verifier: pending.verifier }));
  const rawUser = await authRequest(env, 'user', undefined, t.access_token);
  const account = verifiedAccount(rawUser, secret);
  if (account.email !== pending.email) throw new Error('Email mismatch');
  // The verifier lives in the encrypted server flow, so mail may open in another browser.
  // Do not log that browser into an account until it explicitly confirms the email.
  const stage = { session: { access: t.access_token, refresh: t.refresh_token, expires: Date.now() + t.expires_in * 1000 },
    email: Email.parse(rawUser.email), csrf: randomBytes(32).toString('hex'), expires: Date.now() + 600000,
    ...(pending.visitor ? { visitor: pending.visitor } : {}) };
  if (snapshot.value.bridge) {
    const handoffCode = qaAuthEnabled(env) ? '12345678' : String(randomInt(10000000, 100000000));
    await change<Flow, void>(store, key, () => snapshot.value, f => {
      if (!f.bridge || f.bridge.claimed || f.bridge.sealed) throw new Error('Already prepared');
      f.bridge.codeHash = digest(secret, `handoff:${flow}:${handoffCode}`);
      f.bridge.sealed = seal(stage, secret); f.bridge.expires = stage.expires;
    });
    // Keep the initiating window's cookie, including when email opens in the same browser.
    return [cookie(req, STAGED, seal({ ...stage, flow, handoffCode }, secret), 600)];
  }
  return [cookie(req, STAGED, seal(stage, secret), 600), cookie(req, PENDING, '', 0)];
}
function staged(req: Request, secret: string) {
  const value = unseal<Staged>(cookieValue(req, STAGED), secret);
  if (!value || value.expires < Date.now() || !/^[a-f0-9]{64}$/.test(value.csrf)) throw new Error('Login expired');
  Email.parse(value.email); return value;
}
export function loginConfirmation(req: Request, secret: string, nonce = '') {
  const stage = staged(req, secret);
  const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  if (stage.flow && stage.handoffCode && /^\d{8}$/.test(stage.handoffCode)) {
    return `<!doctype html><html lang="lt"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tavo TARO prisijungimo kodas</title><style>body{background:#15121d;color:#eee;font:18px system-ui;margin:0;padding:40px 24px}main{max-width:480px;margin:auto}h1{color:#dac18c}input{box-sizing:border-box;width:100%;text-align:center;letter-spacing:.15em;font:32px monospace;background:#211b2c;color:#dac18c;border:1px solid #dac18c;border-radius:8px;padding:16px}button{width:100%;font:inherit;background:#dac18c;border:0;border-radius:8px;padding:16px;margin-top:16px}p{line-height:1.6;overflow-wrap:anywhere}</style><main><h1>El. paštas patvirtintas</h1><p>${escape(stage.email)}</p><p><strong>Grįžk į tą TARO langą, kuriame įvedei el. paštą.</strong> Jei atėjai iš „Instagram“, grįžk į „Instagram“ TARO langą ir ten įvesk šį kodą:</p><input id="login-code" aria-label="Vienkartinis prisijungimo kodas" readonly value="${stage.handoffCode}"><button id="copy-code" type="button">NUKOPIJUOTI KODĄ</button><p>Kodas galioja 10 minučių ir veikia tik tavo pradėtame TARO lange. Nesidalink juo su kitais.</p><p id="copy-status" role="status"></p></main><script nonce="${nonce}">document.getElementById('copy-code').addEventListener('click',async()=>{const input=document.getElementById('login-code');try{await navigator.clipboard.writeText(input.value);document.getElementById('copy-status').textContent='Kodas nukopijuotas. Grįžk į TARO langą ir įklijuok.'}catch{input.focus();input.select();document.getElementById('copy-status').textContent='Pažymėk ir nukopijuok kodą arba įvesk jį ranka.'}});</script></html>`;
  }
  return `<!doctype html><html lang="lt"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Patvirtink prisijungimą · mom_justina</title><style>body{background:#15121d;color:#eee;font:18px system-ui;margin:0;padding:48px 24px}main{max-width:480px;margin:auto}h1{color:#dac18c}button{background:#dac18c;border:0;border-radius:8px;padding:16px;width:100%;font:inherit;margin-top:24px}p{line-height:1.6;overflow-wrap:anywhere}a{color:#dac18c}</style><main><h1>El. paštas patvirtintas</h1><p>Prisijungsi kaip <strong>${escape(stage.email)}</strong>.</p><p>Jei tai tavo el. paštas, tęsk į TARO. Slaptažodžio nereikia.</p><form method="post" action="/api/tarot/auth/confirm"><input type="hidden" name="csrf" value="${stage.csrf}"><button type="submit">TĘSTI Į TARO</button></form><p><a href="/">Tai ne mano el. paštas</a></p></main></html>`;
}
export async function confirmLogin(req: Request, env: Env, secret: string, store: Store, csrf: string) {
  const stage = staged(req, secret);
  if (stage.flow) throw new Error('Enter the code in the original window');
  if (csrf !== stage.csrf) throw new Error('Invalid confirmation');
  const account = verifiedAccount(await authRequest(env, 'user', undefined, stage.session.access), secret);
  if (account.email !== canonicalEmail(stage.email)) throw new Error('Email mismatch');
  if (stage.visitor && /^[a-f0-9]{64}$/.test(stage.visitor)) await carryLegacyQuota(store, account.owner, stage.visitor);
  // Single-use confirmation even when two browser requests arrive together.
  const key = `authconfirm/${digest(secret, stage.csrf)}`;
  const accepted = await change<{ used: boolean }, boolean>(store, key, () => ({ used: false }), c => {
    if (c.used) return false; c.used = true; return true;
  });
  if (!accepted) throw new Error('Confirmation already used');
  return [cookie(req, SESSION, seal(stage.session, secret), 2592000), cookie(req, STAGED, '', 0)];
}
export async function completeLogin(req: Request, env: Env, secret: string, store: Store, code: string) {
  const p = pendingLogin(req, secret);
  if (!p || !/^\d{8}$/.test(code)) throw new Error('Invalid code');
  const key = `authflow/${digest(secret, p.flow)}`;
  const snapshot = await store.read<Flow>(key);
  const b = snapshot?.value.bridge;
  if (!b || !same(b.initiator, digest(secret, p.initiator)) || b.claimed || b.attempts >= 5 || !b.expires || b.expires < Date.now() || !b.sealed || !b.codeHash) throw new Error('Login unavailable');
  const hash = digest(secret, `handoff:${p.flow}:${code}`);
  if (!same(b.codeHash, hash)) {
    await change<Flow, void>(store, key, () => snapshot!.value, f => {
      if (f.bridge && !f.bridge.claimed) f.bridge.attempts = Math.min(5, f.bridge.attempts + 1);
    });
    throw new Error('Invalid code');
  }
  const stage = unseal<Staged>(b.sealed, secret);
  if (!stage || stage.expires < Date.now()) throw new Error('Login expired');
  const account = snapshot!.value.direct ? emailAccount(stage.email,secret) : verifiedAccount(await authRequest(env, 'user', undefined, stage.session.access), secret);
  if (account.email !== canonicalEmail(stage.email)) throw new Error('Email mismatch');
  if (stage.visitor && /^[a-f0-9]{64}$/.test(stage.visitor)) await carryLegacyQuota(store, account.owner, stage.visitor);
  const accepted = await change<Flow, boolean>(store, key, () => snapshot!.value, f => {
    const current = f.bridge;
    if (!current || current.claimed || current.attempts >= 5 || !current.expires || current.expires < Date.now() || !same(current.initiator, digest(secret, p.initiator)) || !current.codeHash || !same(current.codeHash, hash)) return false;
    f.used=true; current.claimed = true; current.sealed = ''; current.codeHash = ''; return true;
  });
  if (!accepted) throw new Error('Code already used');
  if (snapshot!.value.direct) {
    const id=randomBytes(32).toString('hex');
    await store.write(`authsession/${digest(secret,id)}`,{sealed:seal({email:stage.email},secret),expires:Date.now()+2592000000,revoked:false});
    return [cookie(req,SESSION,seal({kind:'gmail',id},secret),2592000),cookie(req,PENDING,'',0),cookie(req,STAGED,'',0)];
  }
  return [cookie(req, SESSION, seal(stage.session, secret), 2592000), cookie(req, PENDING, '', 0), cookie(req, STAGED, '', 0)];
}
export const clearLogin = (req: Request) => [cookie(req, SESSION, '', 0), cookie(req, PENDING, '', 0), cookie(req, STAGED, '', 0)];

export async function revokeLogin(req: Request, secret: string, store: Store) {
  const local=unseal<{kind?:string;id?:string}>(cookieValue(req,SESSION),secret);
  if(local?.kind!=='gmail'||!local.id||!/^[a-f0-9]{64}$/.test(local.id))return;
  const key=`authsession/${digest(secret,local.id)}`,saved=await store.read<MailSession>(key);
  if(saved)await change<MailSession,void>(store,key,()=>saved.value,s=>{s.revoked=true;s.sealed='';});
}
