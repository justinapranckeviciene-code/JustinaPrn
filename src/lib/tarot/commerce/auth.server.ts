import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { digest, same, carryLegacyQuota } from './core.server';
import { change, type Store } from './store.server';

import { qaAuthEnabled, qaAuthRequest } from './qa-auth.server';

type Env = Record<string, string | undefined>;
const SESSION = 'tarot_account_v1';
const PENDING = 'tarot_login_v1';
const STAGED = 'tarot_login_confirm_v1';
const REMEMBER = 'tarot_remember_v1';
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
export class LoginDeliveryError extends Error {
  constructor(public code: string, public status = 503, public retryAfter?: number) { super(code); }
}
export function loginDeliveryFailure(error: unknown) {
  const e=error instanceof LoginDeliveryError ? error : new LoginDeliveryError('delivery_unavailable');
  const minutes=e.retryAfter ? Math.max(1,Math.ceil(e.retryAfter/60)) : null;
  const message=e.code==='email_cooldown' ? `Laiškas jau buvo užsakytas. Pakartoti galėsi po ${e.retryAfter} sek.`
    : e.code==='network_cooldown' ? `Per daug prisijungimo užklausų šiame tinkle. Bandyk po ${minutes} min.`
    : e.code==='over_email_send_rate_limit' ? 'Prisijungimo paslauga laikinai pasiekė laiškų siuntimo limitą. Bandyk vėliau.'
    : 'Prisijungimo paslaugai nepavyko išsiųsti laiško. Bandyk vėliau.';
  return {code:e.code,status:e.status,retryAfter:e.retryAfter,message};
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
  if (!response.ok) {
    // Never log provider bodies: they may contain addresses or credentials.
    let code='provider_error';
    try {const body=await response.json();if(typeof body?.code==='string' && /^[a-z_]{3,64}$/.test(body.code))code=body.code;} catch { /* no safe error code */ }
    const retry=Number(response.headers.get('retry-after'));
    throw new LoginDeliveryError(code,response.status===429?429:503,Number.isFinite(retry)&&retry>0?Math.min(3600,Math.ceil(retry)):undefined);
  }
  return response.json();
}
export function verifiedAccount(raw: unknown, secret: string) {
  const u = z.object({ id: z.string().uuid(), email: Email, email_confirmed_at: z.string().min(10), is_anonymous: z.boolean().optional(), banned_until: z.string().nullable().optional() }).parse(raw);
  if (u.is_anonymous || (u.banned_until && Date.parse(u.banned_until) > Date.now())) throw new Error('Email is not verified');
  const email = canonicalEmail(u.email);
  return { owner: digest(secret, `verified-email:${email}`), email, masked: `${u.email.slice(0, 2)}…@${u.email.split('@')[1]}` };
}
export function hasOwnerAccess(account: {email:string}|null, env: Env) {
  if(!account || !env['TAROT_OWNER_EMAIL'])return false;
  try {return account.email===canonicalEmail(env['TAROT_OWNER_EMAIL']);} catch {return false;}
}
export async function accountSession(req: Request, env: Env, secret: string, store?: Store) {
  const empty = { account: null, cookies: [] as string[] };
  const raw = cookieValue(req, SESSION);
  if (!raw) return empty;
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
    const account = verifiedAccount(await authRequest(env, 'user', undefined, session.access), secret);
    if (store) {
      try { cookies.push(...await saveRemembered(req,secret,store,session,account)); }
      catch { /* a temporary device-store failure must not end an otherwise valid session */ }
    }
    return { account, cookies };
  } catch { return { account: null, cookies: [cookie(req, SESSION, '', 0)] }; }
}
export async function startLogin(req: Request, env: Env, secret: string, store: Store, network: string, email: string, visitor?: string) {
  const address = Email.parse(email).toLowerCase();
  const now = Date.now();
  const emailKey=`authrate/${digest(secret, `login-email:${canonicalEmail(address)}`)}`;
  const networkKey=`authrate/${digest(secret,`login-deliveries:v2:${network}`)}`;
  // Check the email first: repeated clicks must not consume the network's hour allowance.
  for (const [key,max,window,code] of [[emailKey,1,60000,'email_cooldown'],[networkKey,5,3600000,'network_cooldown']] as const) {
    const retryAfter=await change<{times:number[]},number>(store,key,()=>({times:[]}),r=>{
      r.times=r.times.filter(t=>t>now-window);
      if(r.times.length>=max)return Math.max(1,Math.ceil((Math.min(...r.times)+window-now)/1000));
      r.times.push(now);return 0;
    });
    if(retryAfter)throw new LoginDeliveryError(code,429,retryAfter);
  }
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const flow = randomBytes(32).toString('hex');
  const initiator = randomBytes(32).toString('hex');
  await store.write(`authflow/${digest(secret, flow)}`, { used: false, expires: now + 3600000,
    bridge: { initiator: digest(secret, initiator), attempts: 0, claimed: false },
    sealed: seal({ verifier, email: canonicalEmail(address), visitor, expires: now + 3600000 }, secret) });
  const redirect = `${new URL(req.url).origin}/api/tarot/auth/callback?flow=${flow}`;
  try {
    await authRequest(env, `otp?redirect_to=${encodeURIComponent(redirect)}`, {
      email: address, create_user: true, code_challenge: challenge, code_challenge_method: 's256',
    });
  } catch(error) {
    // Keep the one-minute email throttle, but failed deliveries must not lock a network for an hour.
    try {await change<{times:number[]},void>(store,networkKey,()=>({times:[]}),r=>{const i=r.times.indexOf(now);if(i>=0)r.times.splice(i,1);});} catch { /* conservative throttle on store failure */ }
    throw error;
  }
  return cookie(req, PENDING, seal({ flow, initiator, expires: now + 3600000 }, secret), 3600);
}
type Bridge = { initiator: string; attempts: number; claimed: boolean; codeHash?: string; sealed?: string; expires?: number };
type Flow = { used: boolean; expires: number; sealed: string; bridge?: Bridge };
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
export const loginRequestedAt = (req: Request, secret: string) => {const p=pendingLogin(req,secret);return p ? p.expires-3600000 : null;};
export async function finishLogin(req: Request, env: Env, secret: string, store: Store) {
  const url = new URL(req.url);
  const flow = url.searchParams.get('flow');
  const code = url.searchParams.get('code');
  if (!flow || !/^[a-f0-9]{64}$/.test(flow) || !code || code.length > 2048) throw new Error('Login expired');
  const key = `authflow/${digest(secret, flow)}`;
  const snapshot = await store.read<Flow>(key);
  if (!snapshot || snapshot.value.used || snapshot.value.expires < Date.now()) throw new Error('Login expired');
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
  return [cookie(req, SESSION, seal(stage.session, secret), 2592000), cookie(req, STAGED, '', 0), ...await saveRemembered(req,secret,store,stage.session,account)];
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
  const account = verifiedAccount(await authRequest(env, 'user', undefined, stage.session.access), secret);
  if (account.email !== canonicalEmail(stage.email)) throw new Error('Email mismatch');
  if (stage.visitor && /^[a-f0-9]{64}$/.test(stage.visitor)) await carryLegacyQuota(store, account.owner, stage.visitor);
  const accepted = await change<Flow, boolean>(store, key, () => snapshot!.value, f => {
    const current = f.bridge;
    if (!current || current.claimed || current.attempts >= 5 || !current.expires || current.expires < Date.now() || !same(current.initiator, digest(secret, p.initiator)) || !current.codeHash || !same(current.codeHash, hash)) return false;
    current.claimed = true; current.sealed = ''; current.codeHash = ''; return true;
  });
  if (!accepted) throw new Error('Code already used');
  return [cookie(req, SESSION, seal(stage.session, secret), 2592000), cookie(req, PENDING, '', 0), cookie(req, STAGED, '', 0), ...await saveRemembered(req,secret,store,stage.session,account)];
}
export const clearLogin = (req: Request) => [cookie(req, SESSION, '', 0), cookie(req, PENDING, '', 0), cookie(req, STAGED, '', 0)];

type Remembered = { owner:string; masked:string; sealed:string; expires:number; revoked:boolean; lock?:string; lockedUntil?:number };
function rememberKey(req: Request, secret: string) {
  const token=cookieValue(req,REMEMBER);
  return /^[a-f0-9]{64}$/.test(token) ? `remember/${digest(secret,token)}` : null;
}
async function saveRemembered(req: Request, secret: string, store: Store, session: Session, account: ReturnType<typeof verifiedAccount>) {
  const key=rememberKey(req,secret), old=key ? await store.read<Remembered>(key) : null;
  if (key && old && !old.value.revoked && old.value.expires>Date.now() && old.value.owner===account.owner) {
    const saved=unseal<Session>(old.value.sealed,secret);
    if(saved?.refresh!==session.refresh || saved?.access!==session.access) {
      await change<Remembered,void>(store,key,()=>old.value,r=>{
        if(!r.revoked && r.owner===account.owner && (r.lockedUntil??0)<=Date.now())r.sealed=seal(session,secret);
      });
    }
    return [];
  }
  if(key && old && !old.value.revoked)await change<Remembered,void>(store,key,()=>old.value,r=>{r.revoked=true;r.sealed='';});
  const token=randomBytes(32).toString('hex');
  await store.write(`remember/${digest(secret,token)}`,{owner:account.owner,masked:account.masked,sealed:seal(session,secret),expires:Date.now()+2592000000,revoked:false});
  return [cookie(req,REMEMBER,token,2592000)];
}
export async function rememberedAccount(req: Request, secret: string, store: Store) {
  const key=rememberKey(req,secret);if(!key)return null;
  const record=await store.read<Remembered>(key);
  return record && !record.value.revoked && record.value.expires>Date.now() ? record.value.masked : null;
}
export async function resumeLogin(req: Request, env: Env, secret: string, store: Store) {
  const key=rememberKey(req,secret);if(!key)throw new Error('Unrecognized device');
  const snapshot=await store.read<Remembered>(key);if(!snapshot)throw new Error('Unrecognized device');
  const lock=randomBytes(16).toString('hex');
  const record=await change<Remembered,Remembered|null>(store,key,()=>snapshot.value,r=>{
    if(r.revoked || r.expires<=Date.now() || (r.lockedUntil??0)>Date.now())return null;
    r.lock=lock;r.lockedUntil=Date.now()+45000;return {...r};
  });
  if(!record)throw new Error('Device unavailable');
  try {
    const session=unseal<Session>(record.sealed,secret);
    if(!session || typeof session.access!=='string' || typeof session.refresh!=='string')throw new Error('Invalid device');
    if(session.expires<=Date.now()+30000){
      const t=Tokens.parse(await authRequest(env,'token?grant_type=refresh_token',{refresh_token:session.refresh}));
      session.access=t.access_token;session.refresh=t.refresh_token;session.expires=Date.now()+t.expires_in*1000;
    }
    const account=verifiedAccount(await authRequest(env,'user',undefined,session.access),secret);
    if(account.owner!==record.owner)throw new Error('Account mismatch');
    await change<Remembered,void>(store,key,()=>record,r=>{
      if(r.revoked || r.lock!==lock || r.expires<=Date.now())throw new Error('Device revoked');
      r.sealed=seal(session,secret);r.lockedUntil=0;r.lock='';
    });
    return [cookie(req,SESSION,seal(session,secret),2592000)];
  } catch(e) {
    try { await change<Remembered,void>(store,key,()=>record,r=>{if(r.lock===lock){r.lockedUntil=0;r.lock='';}}); } catch { /* retry after lock expiry */ }
    throw e;
  }
}
export async function forgetRemembered(req: Request, secret: string, store: Store) {
  const key=rememberKey(req,secret),record=key ? await store.read<Remembered>(key) : null;
  if(key && record)await change<Remembered,void>(store,key,()=>record.value,r=>{r.revoked=true;r.sealed='';r.lock='';r.lockedUntil=0;});
  return [...clearLogin(req),cookie(req,REMEMBER,'',0)];
}
