import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { InputSchema } from '../contracts';
import { generateGuardedReading, aiReady, budgetSnapshot, hasReadingCapacity } from '../guarded.server';
import { commerceStore } from './store.server';
import { acceptPayment, allowance, accountAllowance, carryLegacyQuota, createOrder, digest, fulfill, grantOwnerOrder, publicOrder, same, verifySignature, type Order } from './core.server';

import { hasOwnerAccess, loginDeliveryFailure, authEnabled, accountSession, startLogin, finishLogin, loginConfirmation, confirmLogin, completeLogin, loginPending, loginRequestedAt, qaEmailLink, rememberedAccount, resumeLogin, forgetRemembered, clearLogin } from './auth.server';

import { qaAuthEnabled, QA_EMAIL } from './qa-auth.server';

const BASE = '/api/tarot';
const COOKIE = 'tarot_visitor_v1';
const noStore = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
const json = (data: unknown, status = 200, extra: HeadersInit = {}) => {
  const headers = new Headers(extra);
  for (const [k, v] of Object.entries(noStore)) headers.set(k, v);
  return Response.json(data, { status, headers });
};

function identity(request: Request, secret: string) {
  const cookieValue = request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  const backup = request.headers.get('x-tarot-device') ?? '';
  const validToken = (raw: string) => {
    const [id, sig] = raw.split('.');
    return /^[a-f0-9-]{36}$/.test(id ?? '') && /^[a-f0-9]{64}$/.test(sig ?? '') && same(digest(secret, `visitor:${id}`), sig!) ? id : null;
  };
  const visitor = validToken(cookieValue) || validToken(backup) || randomUUID();
  const deviceToken = `${visitor}.${digest(secret, `visitor:${visitor}`)}`;
  const cookie = `${COOKIE}=${visitor}.${digest(secret, `visitor:${visitor}`)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
  // Vercel supplies/overwrites this trusted header; do not accept a body-provided IP.
  const address = (request.headers.get('x-vercel-forwarded-for') ?? request.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim();
  if (!isIP(address)) throw new Error('Nepavyko patvirtinti tinklo. Pabandyk vėliau.');
  return { owner: digest(secret, `visitor:${visitor}`), network: digest(secret, `network:${address}`), cookie, deviceToken };
}

export async function commerceHttp(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${BASE}/`)) return null;
  const env = process.env;
  const live = env['VERCEL_ENV'] === 'production';
  const qa = !live && env['TAROT_QA'] === 'true';
  const secret = env['TAROT_IDENTITY_SECRET'];
  const webhookSecret = env['TAROT_STRIPE_WEBHOOK_SECRET'];
  if ((!live && !qa) || !secret || !webhookSecret || !env['BLOB_READ_WRITE_TOKEN']) return json({ error: 'Vykdomi techniniai darbai. Pabandyk vėliau.' }, 503);
  const store = commerceStore(env);
  const generate = qa
    ? async () => ({ ok: true as const, reading: { direct: 'BANDOMOJI INTERPRETACIJA. AI užklausa nesiųsta.', story: 'Mokėjimo ir limito patikra.', next: 'Tai bandymo rezultatas.', caution: 'Bandomoji versija.', followups: [] } })
    : generateGuardedReading;
  const view = async (order: Order) => {
    const paymentAvailable = live && order.state === 'payment' && await hasReadingCapacity(order.input, env);
    return { ...publicOrder(order), paymentAvailable, ...(!paymentAvailable ? { paymentUrl: null } : {}) };
  };
  try {
    if (url.pathname === `${BASE}/webhook`) {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
      if (Number(request.headers.get('content-length') ?? 0) > 100_000) return json({}, 413);
      const body = await request.text();
      if (body.length > 100_000 || !verifySignature(body, request.headers.get('stripe-signature') ?? '', webhookSecret)) return json({ error: 'Invalid signature' }, 400);
      const id = await acceptPayment(store, JSON.parse(body), live);
      if (id) {
        // Persist entitlement first, then cache one interpretation even if the customer never returns.
        await fulfill(store, id, generate, true);
        const final = (await store.read<Order>(`order/${id}`))!.value;
        if (final.state === 'running' || (final.state === 'error' && final.attempt < 3)) return json({ received: false }, 503);
      }
      return json({ received: true });
    }
    const browser = identity(request, secret);
    const { network, cookie, deviceToken } = browser;
    const headers = new Headers({ 'set-cookie': cookie });
    const required = authEnabled(env);
    if (qa && qaAuthEnabled(env) && url.pathname === `${BASE}/qa/login` && request.method === 'GET') {
      headers.append('set-cookie', await startLogin(request, env, secret, store, network, QA_EMAIL, browser.owner));
      headers.set('location', '/'); return new Response(null, {status:303,headers});
    }
    if (qa && qaAuthEnabled(env) && url.pathname === `${BASE}/qa/email` && request.method === 'GET') {
      headers.set('content-type','text/html; charset=utf-8');
      return new Response(`<!doctype html><html lang="lt"><meta charset="utf-8"><title>Bandomasis laiškas</title><h1>BANDOMASIS LAIŠKAS</h1><p>Niekam nesiųstas. Tik sintetinė paskyra.</p><a href="${qaEmailLink(request,env,secret)}">Patvirtinti bandomąjį el. paštą</a></html>`,{headers});
    }
    // Harmless preview-only browser regression fixture: no auth, mail or AI calls.
    if (qa && url.pathname === `${BASE}/qa/form-origin`) {
      if (request.method === 'POST') return json({ sameOrigin: request.headers.get('origin') === url.origin });
      const policy = url.searchParams.get('before') === 'true' ? 'no-referrer' : 'same-origin';
      return new Response('<!doctype html><html lang="lt"><meta charset="utf-8"><title>Formos patikra</title><form method="post"><button type="submit">Patikrinti formą</button></form></html>', {
        headers: { ...noStore, 'content-type': 'text/html; charset=utf-8', 'referrer-policy': policy },
      });
    }
    if (required && url.pathname === `${BASE}/auth/callback` && request.method === 'GET') {
      try {
        for (const c of await finishLogin(request, env, secret, store)) headers.append('set-cookie', c);
        headers.set('location', `${BASE}/auth/confirm`);
      } catch { headers.set('location', '/?login=failed'); }
      for (const [k, v] of Object.entries(noStore)) headers.set(k, v);
      return new Response(null, { status: 303, headers });
    }
    if (required && url.pathname === `${BASE}/auth/confirm`) {
      for (const [k, v] of Object.entries(noStore)) headers.set(k, v);
      if (request.method === 'GET') {
        try {
          headers.set('content-type', 'text/html; charset=utf-8');
          // no-referrer turns Origin into null for native form POSTs. Keep the
          // same-origin check and CSRF token intact while allowing this form.
          headers.set('referrer-policy', 'same-origin');
          const nonce = randomUUID().replaceAll('-', '');
          headers.set('content-security-policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
          return new Response(loginConfirmation(request, secret, nonce), { headers });
        } catch { headers.set('location', '/?login=failed'); return new Response(null, { status: 303, headers }); }
      }
      if (request.method !== 'POST' || request.headers.get('origin') !== url.origin || !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
        headers.set('content-type', 'text/html; charset=utf-8');
        headers.set('referrer-policy', 'same-origin');
        return new Response('<!doctype html><html lang="lt"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tęsk prisijungimą · mom_justina</title><body style="background:#15121d;color:#eee;font:18px system-ui;padding:32px"><h1>Tęsk prisijungimą</h1><p>Naršyklė neperdavė formos patvirtinimo. El. pašto iš naujo įvesti nereikia.</p><p><a style="color:#dac18c" href="/api/tarot/auth/confirm">ATIDARYTI PATVIRTINIMĄ</a></p></body></html>', { status: 403, headers });
      }
      const body = await request.text();
      if (body.length > 200) return json({}, 413);
      try {
        for (const c of await confirmLogin(request, env, secret, store, new URLSearchParams(body).get('csrf') ?? '')) headers.append('set-cookie', c);
        headers.set('location', '/?login=success');
      } catch { headers.set('location', '/?login=failed'); }
      return new Response(null, { status: 303, headers });
    }
    const session = required ? await accountSession(request, env, secret, url.pathname === `${BASE}/auth/forget` ? undefined : store) : { account: null, cookies: [] };
    for (const c of session.cookies) headers.append('set-cookie', c);
    const account = session.account;
    const ownerAccess=required && hasOwnerAccess(account,env);
    const owner = required ? account?.owner : browser.owner;
    if (url.pathname === `${BASE}/access` && request.method === 'GET') {
      if (account) await carryLegacyQuota(store, account.owner, browser.owner);
      return json({ deviceToken, authRequired: required, signedIn: Boolean(account), ownerAccess, email: account?.masked, rememberedEmail: required && !account ? await rememberedAccount(request,secret,store) : null, loginPending: required && !account && loginPending(request, secret), loginRequestedAt: required && !account ? loginRequestedAt(request,secret) : null,
        remaining: owner ? (required ? await accountAllowance(store, owner, browser.owner) : await allowance(store, owner, network)) : 0,
        ...(ownerAccess && live ? { ownerBudget: await budgetSnapshot().catch(() => null) } : {}),
        ready: qa || aiReady(env), preview: !live, testAuth: qaAuthEnabled(env) }, 200, headers);
    }
    // Every browser mutation is same-origin, JSON-only, and cookie-bound.
    if (request.method === 'POST' && (request.headers.get('origin') !== url.origin || !request.headers.get('content-type')?.startsWith('application/json'))) return json({ error: 'Invalid origin' }, 403);
    if (required && url.pathname === `${BASE}/auth/start` && request.method === 'POST') {
      const raw = await request.text();
      if (raw.length > 1000) return json({}, 413);
      const { email } = z.object({ email: z.string().email().max(254) }).strict().parse(JSON.parse(raw));
      try { headers.append('set-cookie', await startLogin(request, env, secret, store, network, email, browser.owner)); }
      catch (error) {
        const failure=loginDeliveryFailure(error);
        console.warn('tarot_auth_start_failed',JSON.stringify({code:failure.code,status:failure.status}));
        if(failure.retryAfter)headers.set('retry-after',String(failure.retryAfter));
        return json({error:failure.message,code:failure.code,retryAfter:failure.retryAfter},failure.status,headers);
      }
      return json({ sent: true }, 200, headers);
    }
    if (required && url.pathname === `${BASE}/auth/complete` && request.method === 'POST') {
      const raw = await request.text();
      if (raw.length > 200) return json({}, 413);
      try {
        const { code } = z.object({ code: z.string().regex(/^\d{8}$/) }).strict().parse(JSON.parse(raw));
        for (const c of await completeLogin(request, env, secret, store, code)) headers.append('set-cookie', c);
        return json({ signedIn: true }, 200, headers);
      } catch { return json({ error: 'Kodas neteisingas, nebegalioja arba įvestas kitame lange. Grįžk į tą TARO langą, kuriame įvedei el. paštą. Po 5 neteisingų bandymų paprašyk naujo laiško.' }, 400, headers); }
    }
    if (required && url.pathname === `${BASE}/auth/resume` && request.method === 'POST') {
      const raw=await request.text();if(raw.length>100)return json({},413);
      z.object({}).strict().parse(JSON.parse(raw));
      try {
        for(const c of await resumeLogin(request,env,secret,store))headers.append('set-cookie',c);
        return json({signedIn:true},200,headers);
      } catch {return json({error:'Šiame įrenginyje prisijungimo atkurti nepavyko. Patvirtink el. paštą iš naujo.'},400,headers);}
    }
    if (required && url.pathname === `${BASE}/auth/forget` && request.method === 'POST') {
      for(const c of await forgetRemembered(request,secret,store))headers.append('set-cookie',c);
      return json({forgotten:true},200,headers);
    }
    if (required && url.pathname === `${BASE}/auth/logout` && request.method === 'POST') {
      for (const c of clearLogin(request)) headers.append('set-cookie', c);
      return json({ signedOut: true }, 200, headers);
    }
    if (url.pathname === `${BASE}/orders` && request.method === 'POST') {
      if (!owner) return json({ error: 'Patvirtink savo el. paštą, kad gautum interpretaciją.' }, 401, headers);
      if (account) await carryLegacyQuota(store, account.owner, browser.owner);
      if (!qa && !aiReady(env)) return json({ error: 'Vykdomi techniniai darbai. Pabandyk vėliau.' }, 503, headers);
      const raw = await request.text();
      if (raw.length > 5000) return json({}, 413);
      const { requestId, input } = z.object({ requestId: z.string().uuid(), input: InputSchema }).strict().parse(JSON.parse(raw));
      const id = digest(secret, `order:${owner}:${requestId}`);
      if (!qa && !await hasReadingCapacity(input, env)) return json({error: 'Vykdomi techniniai darbai. Pabandyk vėliau.'}, 503, headers);
      const order = await createOrder(store, owner, network, id, input, Date.now(), required, ownerAccess, required ? browser.owner : undefined);
      if (order.state === 'ready') await fulfill(store, id, generate);
      return json(await view((await store.read<Order>(`order/${id}`))!.value), 200, headers);
    }
    const match = url.pathname.match(/^\/api\/tarot\/orders\/([a-f0-9]{64})(\/retry)?$/);
    if (match) {
      const id = match[1]!;
      let order = await store.read<Order>(`order/${id}`);
      if (!order || (!owner || order.value.owner !== owner) && order.value.owner !== browser.owner) return json({ error: 'Klausimas nerastas šioje naršyklėje.' }, 404, headers);
      if(ownerAccess && order.value.owner===account!.owner && order.value.state==='payment'){
        await grantOwnerOrder(store,id,account!.owner);order=(await store.read<Order>(`order/${id}`))!;
      }
      if (order.value.state === 'ready' || (order.value.state === 'running' && Date.now() - (order.value.started ?? order.value.created) > 240_000)) await fulfill(store, id, generate, true);
      if (match[2]) {
        if (request.method !== 'POST') return json({}, 405);
        await fulfill(store, id, generate, true);
      } else if (request.method !== 'GET') return json({}, 405);
      return json(await view((await store.read<Order>(`order/${id}`))!.value), 200, headers);
    }
    return json({}, 404);
  } catch (e) {
    // Never log questions, payment payloads, visitor addresses, or credentials.
    console.warn('TAROT_COMMERCE_REQUEST_FAILED');
    return json({ error: e instanceof z.ZodError ? 'Patikrink klausimą ir kortas.' : 'Paslauga laikinai nepasiekiama. Klausimo mokėjimas, jei patvirtintas, išsaugotas. Pabandyk dar kartą.' }, e instanceof z.ZodError ? 400 : 503);
  }
}
