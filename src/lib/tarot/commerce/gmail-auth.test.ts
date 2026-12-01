import {afterEach,describe,expect,it,vi} from 'vitest';
const send=vi.hoisted(()=>vi.fn());
vi.mock('./gmail.server',async()=>({...await vi.importActual<typeof import('./gmail.server')>('./gmail.server'),sendGmailCode:send}));
import {startLogin,completeLogin,accountSession,revokeLogin,verifiedAccount} from './auth.server';
import {allowance,digest} from './core.server';
import type {Store} from './store.server';
function memory(){
  const records=new Map<string,{value:any;etag:string}>();
  const store:Store={async read<T>(k:string){return structuredClone(records.get(k)??null) as {value:T;etag:string}|null;},async write(k,value,etag){const old=records.get(k);if(old?.etag!==etag)throw new Error('conflict');records.set(k,{value:structuredClone(value),etag:String(Number(old?.etag??0)+1)});},conflict:()=>true};
  return {store,records};
}
const env={TAROT_EMAIL_MODE:'gmail',GMAIL_SMTP_USER:'sender@example.invalid',GMAIL_SMTP_APP_PASSWORD:'fake-app-password-for-tests'};
const secret='test-gmail-identity-secret',email='reader@example.com';
const request=(cookie='')=>new Request('https://taro.example.com/api/tarot/auth/complete',{headers:{cookie}});
const cookiePair=(c:string)=>c.split(';')[0]!;
async function begin(store:Store,visitor?:string){
  const c=await startLogin(request(),env,secret,store,digest(secret,'network'),email,visitor);
  const code=send.mock.calls.at(-1)![2] as string;
  return {req:request(cookiePair(c)),code};
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();send.mockReset();});
describe('direct Gmail email code',()=>{
  it('sends a code, verifies ownership locally and keeps the existing email quota identity',async()=>{
    send.mockResolvedValue(undefined);const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
    const {store}=memory(),visitor=digest(secret,'old-browser');
    await store.write(`quota/${visitor}`,{free:['old1','old2'],recent:[]});
    const f=await begin(store,visitor);
    expect(f.code).toMatch(/^\d{8}$/);expect(send.mock.calls[0]![1]).toBe(email);
    expect((await accountSession(f.req,env,secret,store)).account).toBeNull();
    const cookies=await completeLogin(f.req,env,secret,store,f.code);
    const signed=request(cookiePair(cookies[0]!));
    const a=await accountSession(signed,env,secret,store);
    const provider=verifiedAccount({id:'550e8400-e29b-41d4-a716-446655440000',email,email_confirmed_at:'2026-12-01T00:00:00Z'},secret);
    expect(a.account?.owner).toBe(provider.owner);
    expect(await allowance(store,provider.owner,provider.owner)).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    await expect(completeLogin(f.req,env,secret,store,f.code)).rejects.toThrow();
    await revokeLogin(signed,secret,store);
    expect((await accountSession(signed,env,secret,store)).account).toBeNull();
    expect(await allowance(store,provider.owner,provider.owner)).toBe(1);
  });
  it('never grants a session for a wrong or locked code',async()=>{
    send.mockResolvedValue(undefined);const {store}=memory();const f=await begin(store);
    for(let n=0;n<5;n++)await expect(completeLogin(f.req,env,secret,store,'00000000')).rejects.toThrow();
    await expect(completeLogin(f.req,env,secret,store,f.code)).rejects.toThrow();
    expect((await accountSession(f.req,env,secret,store)).account).toBeNull();
  });
  it('requires the initiating window even when a code is known',async()=>{
    send.mockResolvedValue(undefined);const {store}=memory();const f=await begin(store);
    await expect(completeLogin(request(),env,secret,store,f.code)).rejects.toThrow();
  });
  it('expires the code after ten minutes',async()=>{
    send.mockResolvedValue(undefined);vi.useFakeTimers();const {store}=memory();const f=await begin(store);
    vi.setSystemTime(Date.now()+600001);
    await expect(completeLogin(f.req,env,secret,store,f.code)).rejects.toThrow();
  });
  it('invalidates an unsent code when SMTP fails',async()=>{
    send.mockRejectedValue(new Error('SMTP unavailable'));const {store,records}=memory();
    await expect(begin(store)).rejects.toThrow();
    const flow=[...records].find(([k])=>k.startsWith('authflow/'))![1].value;
    expect(flow.bridge.claimed).toBe(true);expect(flow.bridge.sealed).toBe('');expect(flow.bridge.codeHash).toBe('');
  });
});
