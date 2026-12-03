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
  for (const [k, v] of Object.entries({ VERCEL_ENV: 'preview', TAROT_QA: 'true', TAROT_QA_AUTH_MOCK: 'false', TAROT_ACCOUNT_AUTH: 'true', TAROT_OWNER_EMAIL: '', TAROT_IDENTITY_SECRET: secret, TAROT_STRIPE_WEBHOOK_SECRET: 'test-hook', BLOB_READ_WRITE_TOKEN: 'test-blob', TAROT_AUTH_URL: 'https://auth.example.com', TAROT_AUTH_PUBLIC_KEY: 'public' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json(user)));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('account-only order HTTP boundary', () => {
  it('completes the two-window code flow in the original window and preserves its allowance', async () => {
    vi.stubEnv('TAROT_QA_AUTH_MOCK','true');
    const cookies = (old: string, response: Response) => {
      const jar = new Map(old.split(';').map(c=>c.trim()).filter(Boolean).map(c=>[c.slice(0,c.indexOf('=')),c.slice(c.indexOf('=')+1)]));
      for (const raw of response.headers.getSetCookie()) {
        const c=raw.split(';')[0]!, i=c.indexOf('=');
        if(raw.includes('Max-Age=0'))jar.delete(c.slice(0,i));else jar.set(c.slice(0,i),c.slice(i+1));
      }
      return [...jar].map(([k,v])=>`${k}=${v}`).join('; ');
    };
    const start=await commerceHttp(request('qa/login'));
    expect(start?.status).toBe(303);
    const original=cookies('',start!);
    const mail=await commerceHttp(request('qa/email',undefined,original));
    const link=(await mail!.text()).match(/href="([^"]+)"/)![1]!.replace('/api/tarot/','');
    const returned=await commerceHttp(request(link)); // email opens without original cookies
    expect(returned?.headers.get('location')).toBe('/api/tarot/auth/confirm');
    const mailWindow=cookies('',returned!);
    const codePage=await commerceHttp(request('auth/confirm',undefined,mailWindow));
    expect(await codePage?.text()).toContain('12345678');
    const before=await (await commerceHttp(request('access',undefined,original)))!.json();
    expect(before).toMatchObject({signedIn:false,loginPending:true});
    expect((await commerceHttp(request('auth/complete',{code:'12345678'},mailWindow)))?.status).toBe(400);
    const completed=await commerceHttp(request('auth/complete',{code:'12345678'},original));
    expect(completed?.status).toBe(200);
    const signedIn=cookies(original,completed!);
    const access=await(await commerceHttp(request('access',undefined,signedIn)))!.json();
    expect(access).toMatchObject({signedIn:true,loginPending:false,remaining:3,testAuth:true});
    const order=await(await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input},signedIn)))!.json();
    expect(order.state).toBe('done');expect(order.result.reading.direct).toContain('BANDOMOJI');
    expect((await(await commerceHttp(request('access',undefined,signedIn)))!.json()).remaining).toBe(2);
    for(let n=0;n<2;n++)await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input},signedIn));
    let active=signedIn;
    for(let n=0;n<2;n++){
      const logout=await commerceHttp(request('auth/logout',{},active));
      const remembered=cookies(active,logout!);
      const out=await(await commerceHttp(request('access',undefined,remembered)))!.json();
      expect(out).toMatchObject({signedIn:false,rememberedEmail:'qa…@taro.invalid'});
      const resumed=await commerceHttp(request('auth/resume',{},remembered));
      expect(resumed?.status).toBe(200);active=cookies(remembered,resumed!);
      const back=await(await commerceHttp(request('access',undefined,active)))!.json();
      expect(back).toMatchObject({signedIn:true,remaining:0});
      const paid=await(await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input},active)))!.json();
      expect(paid.state).toBe('payment');
    }
    const forgotten=await commerceHttp(request('auth/forget',{},active));
    expect(forgotten?.status).toBe(200);
    const cleared=cookies(active,forgotten!);
    expect((await(await commerceHttp(request('access',undefined,cleared)))!.json()).rememberedEmail).toBeNull();
    expect((await commerceHttp(request('auth/resume',{},active)))?.status).toBe(400);
  });
  it('does not expose test login or test mail routes in production',async()=>{
    vi.stubEnv('VERCEL_ENV','production');vi.stubEnv('TAROT_QA_AUTH_MOCK','true');
    expect((await commerceHttp(request('qa/login')))?.status).toBe(404);
    expect((await commerceHttp(request('qa/email')))?.status).toBe(404);
  });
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

describe('verified owner HTTP authorization',()=>{
  it('allows only the issuer-verified configured email and keeps spent credits unchanged',async()=>{
    const account=verifiedAccount(user,secret);
    records.set(`quota/${account.owner}`,{value:{free:['one','two','three'],recent:[]},etag:'1'});
    vi.stubEnv('TAROT_OWNER_EMAIL',user.email);
    const access=await(await commerceHttp(request('access',undefined,signedIn())))!.json();
    expect(access).toMatchObject({signedIn:true,ownerAccess:true,remaining:0});
    for(let n=0;n<5;n++){
      const o=await(await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input},signedIn())))!.json();
      expect(o).toMatchObject({state:'done',ownerAccess:true,paid:false,paymentUrl:null});
    }
    expect(records.get(`quota/${account.owner}`)!.value).toMatchObject({free:['one','two','three']});
  });
  it('does not trust an email, claimed owner flag, or another verified account',async()=>{
    vi.stubEnv('TAROT_OWNER_EMAIL','owner@example.com');
    expect((await(await commerceHttp(request('access',undefined,signedIn())))!.json()).ownerAccess).toBe(false);
    expect((await(await commerceHttp(request('access')))!.json()).ownerAccess).toBe(false);
    expect((await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input,email:'owner@example.com',ownerAccess:true})))?.status).toBe(401);
    expect((await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input,ownerAccess:true},signedIn())))?.status).toBe(400);
    for(let n=0;n<4;n++){
      const o=await(await commerceHttp(request('orders',{requestId:crypto.randomUUID(),input},signedIn())))!.json();
      expect(o.state).toBe(n<3?'done':'payment');expect(o.ownerAccess).toBe(false);
    }
  });
  it('unblocks the owner saved payment screen without charging or changing foreign orders',async()=>{
    const account=verifiedAccount(user,secret),id=digest(secret,'saved-owner-order');
    records.set(`order/${id}`,{value:{id,owner:account.owner,input,created:Date.now(),state:'payment',attempt:0},etag:'1'});
    vi.stubEnv('TAROT_OWNER_EMAIL',user.email);
    const o=await(await commerceHttp(request(`orders/${id}`,undefined,signedIn())))!.json();
    expect(o).toMatchObject({state:'done',ownerAccess:true,paid:false,paymentUrl:null});
  });
});
