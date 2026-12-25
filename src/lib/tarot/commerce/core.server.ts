import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InputSchema, type InterpretResult } from '../contracts';
import { change, type Store } from './store.server';

export const PAYMENT_LINK_ID = 'plink_1UhWRB7qxQalnFPLzngzN5DD';
export const PAYMENT_LINK_URL = 'https://buy.stripe.com/aFa3cpg1Oaci2BW9gN0kE02';
export type Input = z.infer<typeof InputSchema>;
export type Order = {
  id: string; owner: string; input: Input; created: number;
  state: 'created' | 'payment' | 'ready' | 'running' | 'done' | 'error';
  free?: boolean; ownerAccess?: boolean; session?: string; attempt: number; started?: number;
  result?: InterpretResult;
};
type Quota = { free: string[]; recent: number[] };
export const digest = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex');
export function same(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
export function verifySignature(body: string, header: string, secret: string, now = Date.now()): boolean {
  const fields = header.split(',').map(x => x.split('='));
  const time = fields.find(([k]) => k === 't')?.[1] ?? '';
  if (!/^\d+$/.test(time) || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const expected = digest(secret, `${time}.${body}`);
  return fields.some(([k, v]) => k === 'v1' && /^[a-f0-9]{64}$/.test(v ?? '') && same(expected, v!));
}
async function reserveFree(store: Store, subject: string, id: string): Promise<boolean> {
  return change<Quota, boolean>(store, `quota/${subject}`, () => ({ free: [], recent: [] }), q => {
    if (q.free.includes(id)) return true;
    if (q.free.length >= 3) return false;
    q.free.push(id); return true;
  });
}
export async function allowance(store: Store, owner: string, network: string) {
  const [a, b] = await Promise.all([store.read<Quota>(`quota/${owner}`), store.read<Quota>(`quota/${network}`)]);
  return Math.max(0, 3 - Math.max(a?.value.free.length ?? 0, b?.value.free.length ?? 0));
}
// A signed browser identifier is a second, server-side lifetime allowance.
// Independent devices on shared Wi-Fi remain independent. Historical account
// and legacy visitor allowances are preserved; the new device counter is separate.
async function deviceFree(store: Store, device: string) {
  const [legacy, current] = await Promise.all([store.read<Quota>(`quota/${device}`), store.read<Quota>(`devicequota/${device}`)]);
  return new Set([...(legacy?.value.free ?? []), ...(current?.value.free ?? [])]);
}
export async function accountAllowance(store: Store, owner: string, device: string) {
  const [remaining, used] = await Promise.all([allowance(store, owner, owner), deviceFree(store, device)]);
  return Math.max(0, Math.min(remaining, 3 - used.size));
}
async function reserveAccountFree(store: Store, owner: string, device: string | undefined, id: string) {
  if (!device) return reserveFree(store, owner, id);
  const old = await store.read<Quota>(`quota/${device}`);
  const account = await store.read<Quota>(`quota/${owner}`);
  if (account?.value.free.includes(id)) return true;
  if ((account?.value.free.length ?? 0) >= 3) return false;
  const key = `devicequota/${device}`;
  const allowed = await change<Quota, boolean>(store, key, () => ({free: [], recent: []}), q => {
    const used = new Set([...(old?.value.free ?? []), ...q.free]);
    if (used.has(id)) return true;
    if (used.size >= 3) return false;
    q.free.push(id); return true;
  });
  if (!allowed) return false;
  if (await reserveFree(store, owner, id)) return true;
  // A concurrent request on another device used the account's last credit.
  // Return this device's unused reservation without touching successful grants.
  await change<Quota, void>(store, key, () => ({free: [], recent: []}), q => { q.free = q.free.filter(x => x !== id); });
  return false;
}
export async function carryLegacyQuota(store: Store, account: string, visitor: string) {
  const old = await store.read<Quota>(`quota/${visitor}`);
  await change<Quota, void>(store, `quota/${account}`, () => ({ free: [], recent: [] }), q => {
    // Carry only this visitor's previous usage, never the shared network's quota.
    // Keep order IDs so relinking is idempotent and different old browsers add up.
    for (const id of old?.value.free ?? []) {
      if (q.free.length >= 3) break;
      if (!q.free.includes(id)) q.free.push(id);
    }
  });
}
// Called only after the HTTP layer validates the configured owner's email with the issuer.
export async function grantOwnerOrder(store: Store, id: string, owner: string) {
  const old=await store.read<Order>(`order/${id}`);
  if(!old || old.value.owner!==owner)throw new Error('Request mismatch');
  return change<Order,Order>(store,`order/${id}`,()=>old.value,order=>{
    if(order.owner!==owner)throw new Error('Request mismatch');
    if(order.state==='payment' && !order.session){order.ownerAccess=true;order.state='ready';}
    return {...order};
  });
}
export async function createOrder(store: Store, owner: string, network: string, id: string, input: Input, now = Date.now(), account = false, ownerAccess = false, device?: string) {
  const existing = await store.read<Order>(`order/${id}`);
  if (existing) {
    if (existing.value.owner !== owner || JSON.stringify(existing.value.input) !== JSON.stringify(input)) throw new Error('Request mismatch');
    if(ownerAccess && existing.value.state==='payment')return grantOwnerOrder(store,id,owner);
    if (existing.value.state !== 'created') return existing.value;
    const complimentary=ownerAccess || Boolean(existing.value.ownerAccess);
    const free = !complimentary && (account ? await reserveAccountFree(store, owner, device, id) : await reserveFree(store, network, id) && await reserveFree(store, owner, id));
    return change<Order, Order>(store, `order/${id}`, () => existing.value, order => {
      if (order.state === 'created') { order.free = free;order.ownerAccess=complimentary; order.state = complimentary || free ? 'ready' : 'payment'; }
      return { ...order };
    });
  }
  const limited = !ownerAccess && await change<Quota, boolean>(store, `rate/${network}`, () => ({ free: [], recent: [] }), q => {
    q.recent = q.recent.filter(t => t > now - 3600_000);
    if (q.recent.length >= 20) return true;
    q.recent.push(now); return false;
  });
  if (limited) throw new Error('Per daug bandymų. Pabandyk po valandos.');
  const initial: Order = { id, owner, input, created: now, state: 'created', attempt: 0, ...(ownerAccess ? {ownerAccess:true} : {}) };
  // One contender creates the immutable question before quota allocation.
  try { await store.write(`order/${id}`, initial); }
  catch (e) { if (!store.conflict(e)) throw e; return createOrder(store, owner, network, id, input, now, account, ownerAccess, device); }
  const free = !ownerAccess && (account ? await reserveAccountFree(store, owner, device, id) : await reserveFree(store, network, id) && await reserveFree(store, owner, id));
  return change<Order, Order>(store, `order/${id}`, () => initial, order => {
    if (order.state === 'created') { order.free = free; order.state = order.ownerAccess || free ? 'ready' : 'payment'; }
    return { ...order };
  });
}
const SessionSchema = z.object({
  id: z.string().startsWith('cs_'), payment_status: z.string(), payment_link: z.string().nullable(),
  mode: z.string(), currency: z.string().nullable(), amount_total: z.number().int().nullable(),
  client_reference_id: z.string().nullable(), livemode: z.boolean(),
});
export async function acceptPayment(store: Store, event: unknown, live: boolean) {
  const parsed = z.object({ type: z.string(), livemode: z.boolean(), data: z.object({ object: z.unknown() }) }).safeParse(event);
  if (!parsed.success) throw new Error('Invalid event');
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(parsed.data.type)) return null;
  const s = SessionSchema.parse(parsed.data.data.object);
  if (parsed.data.livemode !== live || s.livemode !== live || s.payment_link !== PAYMENT_LINK_ID ||
      s.mode !== 'payment' || s.payment_status !== 'paid' || s.currency !== 'eur' || s.amount_total !== 499 ||
      !/^[a-f0-9]{64}$/.test(s.client_reference_id ?? '')) return null;
  const id = s.client_reference_id!;
  const snapshot = await store.read<Order>(`order/${id}`);
  // Other products and direct payments without a saved TARO question never grant access.
  if (!snapshot || snapshot.value.free || snapshot.value.ownerAccess) return null;
  const paymentKey = `payment/${digest('tarot-session-id', s.id)}`;
  const claimed = await change<{ order: string }, boolean>(store, paymentKey, () => ({ order: id }), p => p.order === id);
  if (!claimed) return null;
  return change<Order, string | null>(store, `order/${id}`, () => snapshot.value, order => {
    if (order.session && order.session !== s.id) return null;
    if (order.state === 'payment') { order.session = s.id; order.state = 'ready'; }
    return order.session === s.id ? id : null;
  });
}
export async function fulfill(store: Store, id: string, generate: (input: Input, client: string) => Promise<InterpretResult>, retry = false) {
  const snapshot = await store.read<Order>(`order/${id}`);
  if (!snapshot) return;
  const execute = await change<Order, boolean>(store, `order/${id}`, () => snapshot.value, order => {
    // The function's hard duration is 180s; a 240s lock cannot overlap its old worker.
    if (order.state === 'running' && Date.now() - (order.started ?? order.created) > 240_000) {
      order.state = 'error';
      order.result = { ok: false, error: 'Atsakymas nutrūko. Klausimas ir mokėjimas išsaugoti.', retryable: true };
    }
    if (order.state !== 'ready' && !(retry && order.state === 'error' && order.attempt < 3)) return false;
    if (!order.free && !order.ownerAccess && !order.session) return false;
    order.state = 'running'; order.started = Date.now(); order.attempt++; return true;
  });
  if (!execute) return;
  let result: InterpretResult;
  try { result = await generate(snapshot.value.input, snapshot.value.owner); }
  catch { result = { ok: false, error: 'Atsakymas nutrūko. Mokėjimas išsaugotas.', retryable: true }; }
  await change<Order, void>(store, `order/${id}`, () => snapshot.value, order => {
    order.result = result; order.state = result.ok ? 'done' : 'error';
  });
}
export function publicOrder(order: Order) {
  return { id: order.id, input: order.input, state: order.state, free: Boolean(order.free), ownerAccess:Boolean(order.ownerAccess),
    paid: Boolean(order.session), result: order.result,
    retryable: order.state === 'error' && order.attempt < 3,
    paymentUrl: order.state === 'payment' ? `${PAYMENT_LINK_URL}?client_reference_id=${order.id}` : null };
}
