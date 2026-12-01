import {afterEach,describe,expect,it,vi} from 'vitest';
import {accountSession,rememberedAccount,resumeLogin,forgetRemembered,seal,unseal} from './auth.server';
import {digest} from './core.server';
import type {Store} from './store.server';
const secret='remember-test-secret',env={TAROT_AUTH_URL:'https://auth.example.com',TAROT_AUTH_PUBLIC_KEY:'public'};
const user={id:'550e8400-e29b-41d4-a716-446655440000',email:'reader@example.com',email_confirmed_at:'2026-12-01T00:00:00Z'};
function memory(){
  const records=new Map<string,{value:any;etag:string}>();
  const store:Store={async read<T>(k:string){return structuredClone(records.get(k)??null) as {value:T;etag:string}|null;},async write(k,value,etag){const old=records.get(k);if(old?.etag!==etag)throw new Error('conflict');records.set(k,{value:structuredClone(value),etag:String(Number(old?.etag??0)+1)});},conflict:()=>true};
  return{store,records};
}
const request=(c='')=>new Request('https://taro.example.com/api/tarot/access',{headers:{cookie:c}});
async function setup(){
  const {store,records}=memory();
  const fetch=vi.fn().mockImplementation(async()=>Response.json(user));vi.stubGlobal('fetch',fetch);
  const active=`tarot_account_v1=${seal({access:'a'.repeat(30),refresh:'r'.repeat(30),expires:Date.now()+3600000},secret)}`;
  const result=await accountSession(request(active),env,secret,store);
  const remembered=result.cookies.find(c=>c.startsWith('tarot_remember_v1='))!;
  const pair=remembered.split(';')[0]!,token=pair.split('=')[1]!,key=`remember/${digest(secret,token)}`;
  return{store,records,fetch,active,pair,key};
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('remembered verified device',()=>{
  it('recognizes a verified device without silently signing in after logout',async()=>{
    const f=await setup();
    expect(await rememberedAccount(request(f.pair),secret,f.store)).toBe('re…@example.com');
    expect((await accountSession(request(f.pair),env,secret,f.store)).account).toBeNull();
    const cookies=await resumeLogin(request(f.pair),env,secret,f.store);
    expect(cookies[0]).toContain('HttpOnly; SameSite=Lax; Secure');
    const restored=await accountSession(request(cookies[0]!.split(';')[0]!),env,secret);
    expect(restored.account?.email).toBe(user.email);
  });
  it('cannot recognize or resume an account from an email or forged device cookie',async()=>{
    const f=await setup();
    expect(await rememberedAccount(request('email=reader@example.com'),secret,f.store)).toBeNull();
    await expect(resumeLogin(request(),env,secret,f.store)).rejects.toThrow();
    await expect(resumeLogin(request('tarot_remember_v1='+'0'.repeat(64)),env,secret,f.store)).rejects.toThrow();
  });
  it('revokes remembered access and rejects a replayed old cookie after forgetting',async()=>{
    const f=await setup();const cleared=await forgetRemembered(request(f.pair),secret,f.store);
    expect(cleared.join(';')).toContain('tarot_remember_v1=; Path=/; Max-Age=0');
    expect(await rememberedAccount(request(f.pair),secret,f.store)).toBeNull();
    await expect(resumeLogin(request(f.pair),env,secret,f.store)).rejects.toThrow();
    expect(f.records.get(f.key)!.value.sealed).toBe('');
  });
  it('expires trusted device access after thirty days',async()=>{
    vi.useFakeTimers();const f=await setup();vi.setSystemTime(Date.now()+2592000001);
    expect(await rememberedAccount(request(f.pair),secret,f.store)).toBeNull();
    await expect(resumeLogin(request(f.pair),env,secret,f.store)).rejects.toThrow();
  });
  it('still requires issuer validation and rejects a revoked provider session',async()=>{
    const f=await setup();f.fetch.mockResolvedValue(new Response('',{status:401}));
    await expect(resumeLogin(request(f.pair),env,secret,f.store)).rejects.toThrow();
    expect(f.records.get(f.key)!.value.lockedUntil).toBe(0);
  });
  it('refreshes expired provider credentials before issuing a session',async()=>{
    const f=await setup(),r=f.records.get(f.key)!;
    r.value.sealed=seal({access:'old',refresh:'old-refresh-token',expires:0},secret);
    f.fetch.mockReset().mockResolvedValueOnce(Response.json({access_token:'n'.repeat(30),refresh_token:'s'.repeat(30),expires_in:3600})).mockResolvedValueOnce(Response.json(user));
    await resumeLogin(request(f.pair),env,secret,f.store);
    expect(f.fetch.mock.calls[0]![0]).toContain('grant_type=refresh_token');
    expect(unseal<any>(f.records.get(f.key)!.value.sealed,secret).refresh).toBe('s'.repeat(30));
  });
  it('locks concurrent resume attempts so provider refresh cannot race',async()=>{
    const f=await setup();
    const results=await Promise.allSettled([1,2].map(()=>resumeLogin(request(f.pair),env,secret,f.store)));
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  });
  it('rejects a provider identity that no longer matches the remembered account',async()=>{
    const f=await setup();f.fetch.mockResolvedValue(Response.json({...user,email:'other@example.com'}));
    await expect(resumeLogin(request(f.pair),env,secret,f.store)).rejects.toThrow('Account mismatch');
  });
});
