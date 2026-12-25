import { describe, expect, it, vi } from 'vitest';
import { createOrder, allowance, accountAllowance, carryLegacyQuota, grantOwnerOrder, acceptPayment, fulfill, digest, verifySignature, PAYMENT_LINK_ID, type Order } from './core.server';
import type { Store } from './store.server';
import { usageChargeMicroEur, chargeMicroEur } from '../wallet-core';

class Conflict extends Error {}
function memory(): Store {
  const records = new Map<string, { value: unknown; revision: number }>();
  return {
    async read<T>(key: string) { const r = records.get(key); return r ? { value: structuredClone(r.value) as T, etag: String(r.revision) } : null; },
    async write(key, value, etag) {
      const old = records.get(key);
      if (old ? etag !== String(old.revision) : etag !== undefined) throw new Conflict();
      records.set(key, { value: structuredClone(value), revision: (old?.revision ?? 0) + 1 });
    },
    conflict: e => e instanceof Conflict,
  };
}
const owner = digest('test', 'owner');
const network = digest('test', 'network');
const id = (n: number) => digest('test', `order-${n}`);
const input = { question: 'Ar verta keisti darbą?', cards: [{ id: 'major-0' }, { id: 'major-1' }, { id: 'major-2' }] };
const success = { ok: true as const, reading: { direct: 'Taip.', story: 'Istorija.', next: 'Veik.', caution: 'Apgalvok.', followups: [] } };
const event = (order: string, overrides: Record<string, unknown> = {}, type = 'checkout.session.completed') => ({
  type, livemode: true, data: { object: {
    id: 'cs_live_testing', livemode: true, payment_link: PAYMENT_LINK_ID, mode: 'payment', currency: 'eur', amount_total: 499,
    client_reference_id: order, payment_status: 'paid', ...overrides,
  } },
});
async function paymentOrder(store: Store) {
  for (let n = 0; n < 3; n++) await createOrder(store, owner, network, id(n), input);
  return createOrder(store, owner, network, id(3), input);
}
describe('TARO one-question commerce', () => {
  it('grants exactly 3 free questions; repeats do not consume another allowance', async () => {
    const store = memory();
    for (let n = 0; n < 3; n++) expect((await createOrder(store, owner, network, id(n), input)).state).toBe('ready');
    expect(await allowance(store, owner, network)).toBe(0);
    expect((await createOrder(store, owner, network, id(0), input)).free).toBe(true);
    expect((await createOrder(store, owner, network, id(3), input)).state).toBe('payment');
  });
  it('retains the server limit after cookie reset or changing IP with the same browser', async () => {
    const store = memory(); await paymentOrder(store);
    expect((await createOrder(store, digest('x', 'new-cookie'), network, id(4), input)).state).toBe('payment');
    expect((await createOrder(store, owner, digest('x', 'new-network'), id(5), input)).state).toBe('payment');
  });
  it('parallel requests across server replicas cannot exceed 3 free grants', async () => {
    const store = memory();
    const orders = await Promise.all(Array.from({ length: 8 }, (_, n) => createOrder(store, owner, network, id(n), input)));
    expect(orders.filter(o => o.free)).toHaveLength(3);
  });
  it('never treats an unpaid, wrong-price, foreign-product or wrong-mode payment as paid', async () => {
    const store = memory(); await paymentOrder(store);
    for (const patch of [{ payment_status: 'unpaid' }, { amount_total: 498 }, { amount_total: 500 }, { currency: 'usd' }, { payment_link: 'soliaris' }, { mode: 'subscription' }, { livemode: false }]) {
      expect(await acceptPayment(store, event(id(3), patch), true)).toBeNull();
    }
    expect((await store.read<Order>(`order/${id(3)}`))!.value.state).toBe('payment');
    const generate = vi.fn(async () => success);
    await fulfill(store, id(3), generate);
    expect(generate).not.toHaveBeenCalled();
  });
  it('fulfills delayed success; duplicate webhooks and parallel polls deliver a single cached result', async () => {
    const store = memory(); await paymentOrder(store);
    expect(await acceptPayment(store, event(id(3), { payment_status: 'unpaid' }), true)).toBeNull();
    await acceptPayment(store, event(id(3), {}, 'checkout.session.async_payment_succeeded'), true);
    const generate = vi.fn(async () => success);
    await Promise.all([fulfill(store, id(3), generate), fulfill(store, id(3), generate)]);
    await acceptPayment(store, event(id(3)), true); await fulfill(store, id(3), generate, true);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await store.read<Order>(`order/${id(3)}`))!.value.result).toEqual(success);
  });
  it('cannot spend the same session on another question', async () => {
    const store = memory(); await paymentOrder(store);
    await createOrder(store, owner, network, id(4), input);
    await acceptPayment(store, event(id(3)), true);
    expect(await acceptPayment(store, event(id(4)), true)).toBeNull();
    expect((await store.read<Order>(`order/${id(4)}`))!.value.state).toBe('payment');
  });
  it('keeps the paid entitlement after an AI failure and caps explicit retries', async () => {
    const store = memory(); await paymentOrder(store); await acceptPayment(store, event(id(3)), true);
    const generate = vi.fn(async () => ({ ok: false as const, error: 'Laikina klaida', retryable: true }));
    for (let n = 0; n < 5; n++) await fulfill(store, id(3), generate, true);
    expect(generate).toHaveBeenCalledTimes(3);
    expect((await store.read<Order>(`order/${id(3)}`))!.value.session).toBe('cs_live_testing');
  });
  it('does not overlap a running worker and can recover after its hard deadline', async () => {
    const store = memory(); await paymentOrder(store); await acceptPayment(store, event(id(3)), true);
    const old = (await store.read<Order>(`order/${id(3)}`))!;
    await store.write(`order/${id(3)}`, { ...old.value, state: 'running', started: Date.now(), attempt: 1 }, old.etag);
    const generate = vi.fn(async () => success);
    await fulfill(store, id(3), generate, true);
    expect(generate).not.toHaveBeenCalled();
    const stuck = (await store.read<Order>(`order/${id(3)}`))!;
    await store.write(`order/${id(3)}`, { ...stuck.value, started: Date.now() - 241000 }, stuck.etag);
    await fulfill(store, id(3), generate, true);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await store.read<Order>(`order/${id(3)}`))!.value.state).toBe('done');
  });
  it('binds the question and cards to the saved order', async () => {
    const store = memory(); await createOrder(store, owner, network, id(0), input);
    await expect(createOrder(store, owner, network, id(0), { ...input, question: 'Kitas klausimas' })).rejects.toThrow('mismatch');
  });
  it('rejects tampering, missing signatures, and replayed/old webhook timestamps', () => {
    const body = JSON.stringify(event(id(3))); const now = 1796050000000; const t = now / 1000;
    const signature = `t=${t},v1=${digest('secret', `${t}.${body}`)}`;
    expect(verifySignature(body, signature, 'secret', now)).toBe(true);
    expect(verifySignature(body + ' ', signature, 'secret', now)).toBe(false);
    expect(verifySignature(body, signature, 'secret', now + 301000)).toBe(false);
    expect(verifySignature(body, '', 'secret', now)).toBe(false);
    expect(verifySignature(body, signature, 'different-secret', now)).toBe(false);
  });
  it('accounts standard token prices below the conservative pre-request reserve', () => {
    expect(usageChargeMicroEur(1000, 1000)).toBe(90000);
    expect(usageChargeMicroEur(1000, 1000)).toBeLessThan(chargeMicroEur(1000, 1000));
  });
});


describe('verified email lifetime allowance', () => {
  it('does not renew after a new day, browser or network', async () => {
    const store = memory();
    const account = digest('test', 'verified-email:user@example.com');
    for (let n = 0; n < 3; n++) expect((await createOrder(store, account, id(100 + n), id(200 + n), input, 100000 + n, true)).free).toBe(true);
    expect((await createOrder(store, account, id(500), id(203), input, 86400000 * 10, true)).state).toBe('payment');
    expect(await allowance(store, account, account)).toBe(0);
  });
  it('gives independent accounts their allowance on a shared network', async () => {
    const store = memory();
    for (let n = 0; n < 3; n++) await createOrder(store, owner, network, id(300 + n), input, Date.now(), true);
    expect((await createOrder(store, id(400), network, id(303), input, Date.now(), true)).free).toBe(true);
  });
  it('caps concurrent requests from several devices at three', async () => {
    const store = memory();
    const orders = await Promise.all(Array.from({ length: 8 }, (_, n) => createOrder(store, owner, id(500 + n), id(600 + n), input, Date.now(), true)));
    expect(orders.filter(o => o.free)).toHaveLength(3);
  });
  it('combines different legacy browsers without counting the same orders twice', async () => {
    const store = memory(); const account = id(800), visitorA = id(801), visitorB = id(802);
    await store.write(`quota/${visitorA}`, {free:[id(803),id(804)],recent:[]});
    await store.write(`quota/${visitorB}`, {free:[id(805),id(806)],recent:[]});
    await carryLegacyQuota(store, account, visitorA);
    await carryLegacyQuota(store, account, visitorA);
    expect(await allowance(store,account,account)).toBe(1);
    await carryLegacyQuota(store, account, visitorB);
    expect(await allowance(store,account,account)).toBe(0);
  });
  it('carries visitor usage once and never lowers account usage', async () => {
    const store = memory(); await paymentOrder(store);
    const account = id(700);
    await carryLegacyQuota(store, account, owner);
    await carryLegacyQuota(store, account, owner);
    await carryLegacyQuota(store, account, id(701));
    expect(await allowance(store, account, account)).toBe(0);
    expect((await createOrder(store, account, network, id(702), input, Date.now(), true)).state).toBe('payment');
  });
});

describe('server-granted owner readings',()=>{
  it('keeps historical free usage and permits owner readings beyond the public request allowance',async()=>{
    const store=memory();await paymentOrder(store);
    for(let n=10;n<35;n++){
      const o=await createOrder(store,owner,network,id(n),input,Date.now(),true,true);
      expect(o).toMatchObject({state:'ready',ownerAccess:true,free:false});
    }
    expect(await allowance(store,owner,owner)).toBe(0);
  });
  it('upgrades only an existing unpaid order belonging to the owner and caches its result once',async()=>{
    const store=memory(),o=await paymentOrder(store);
    await expect(grantOwnerOrder(store,o.id,digest('test','other'))).rejects.toThrow('Request mismatch');
    expect((await grantOwnerOrder(store,o.id,owner)).ownerAccess).toBe(true);
    const generate=vi.fn().mockResolvedValue(success);
    await fulfill(store,o.id,generate);await fulfill(store,o.id,generate);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await store.read<Order>(`order/${o.id}`))!.value).toMatchObject({state:'done',ownerAccess:true});
    expect(await allowance(store,owner,owner)).toBe(0);
  });
  it('keeps ordinary accounts paid after three free questions',async()=>{
    const store=memory();
    for(let n=0;n<3;n++)await createOrder(store,owner,network,id(n),input,Date.now(),true,false);
    const o=await createOrder(store,owner,network,id(3),input,Date.now(),true,false);
    expect(o.state).toBe('payment');expect(o.ownerAccess).not.toBe(true);
  });
});

describe('signed device free-reading allowance', () => {
  it('does not renew the three free questions by switching verified accounts in one browser', async () => {
    const store = memory(), device = id(900), another = id(901);
    for(let n=0;n<3;n++) expect((await createOrder(store,owner,network,id(910+n),input,Date.now(),true,false,device)).free).toBe(true);
    expect(await accountAllowance(store,another,device)).toBe(0);
    expect((await createOrder(store,another,network,id(913),input,Date.now(),true,false,device)).state).toBe('payment');
    expect((await createOrder(store,another,network,id(914),input,Date.now(),true,false,id(902))).free).toBe(true);
    expect((await createOrder(store,owner,network,id(915),input,Date.now(),true,false,id(903))).state).toBe('payment');
  });
  it('caps concurrent different verified accounts on one browser and preserves owner access', async () => {
    const store=memory(), device=id(920);
    const orders=await Promise.all(Array.from({length:8},(_,n)=>createOrder(store,id(930+n),network,id(940+n),input,Date.now(),true,false,device)));
    expect(orders.filter(o=>o.free)).toHaveLength(3);
    const complimentary=await createOrder(store,owner,network,id(950),input,Date.now(),true,true,device);
    expect(complimentary.ownerAccess).toBe(true);
    expect(complimentary.state).toBe('ready');
  });
  it('keeps legacy device credits and does not reset them', async () => {
    const store=memory(), device=id(960);
    await store.write(`quota/${device}`,{free:[id(961),id(962)],recent:[]});
    expect(await accountAllowance(store,owner,device)).toBe(1);
    expect((await createOrder(store,owner,network,id(963),input,Date.now(),true,false,device)).free).toBe(true);
    expect((await createOrder(store,id(964),network,id(965),input,Date.now(),true,false,device)).state).toBe('payment');
  });
});
