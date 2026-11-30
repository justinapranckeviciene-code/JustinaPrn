// Isolated preview only. Credentials arrive on hidden stdin, never in arguments/files.
import { createHmac, randomUUID } from 'node:crypto';
process.stdin.setRawMode?.(true);
process.stdin.resume();
console.log('Ready for preview QA JSON on hidden stdin.');
const config = await new Promise(resolve => {
  let data = '';
  process.stdin.on('data', chunk => { data += chunk.toString(); if (data.includes('\n')) { process.stdin.pause(); resolve(JSON.parse(data.trim())); } });
});
const origin = new URL(config.url).origin;
if (origin === 'https://mom-justina-taro.vercel.app') throw new Error('Production forbidden');
const cookies = new Map();
function capture(r) { for (const c of r.headers.getSetCookie()) { const item = c.split(';')[0]; const i = item.indexOf('='); cookies.set(item.slice(0,i), item.slice(i+1)); } }
const cookieHeader = () => [...cookies].map(([k,v])=>`${k}=${v}`).join('; ');
let url = config.url;
for (let n=0;n<6;n++) {
  const r = await fetch(url, { redirect: 'manual', headers: { cookie: cookieHeader() } }); capture(r);
  if (r.status >=300 && r.status<400 && r.headers.get('location')) { url = new URL(r.headers.get('location'),url).href; continue; }
  if (!r.ok) throw new Error(`Preview access ${r.status}`); break;
}
let deviceToken;
async function api(path, body, extra = {}) {
  const r = await fetch(`${origin}/api/tarot/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie: cookieHeader(), origin, ...(deviceToken ? { 'x-tarot-device': deviceToken } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }); capture(r);
  const value = await r.json();
  if (value.deviceToken) deviceToken = value.deviceToken;
  return { status:r.status, value };
}
const check = (v,m) => { if(!v) throw new Error(m); };
const access = await api('access');
check(access.status===200 && access.value.preview===true && access.value.ready===true, 'Preview QA mode unavailable');
check(access.value.remaining===3,'Expected isolated fresh allowance');
const input = { question:'Bandomasis klausimas: ar verta keisti darbą?', cards:[{id:'major-0'},{id:'major-1'},{id:'major-2'}] };
const ids = Array.from({length:3},randomUUID);
const free = await Promise.all(ids.map(requestId=>api('orders',{requestId,input})));
check(free.every(r=>r.status===200 && r.value.free && r.value.state==='done'),'Exactly three parallel free results');
check(free.every(r=>r.value.result.reading.direct.startsWith('BANDOMOJI')),'Must never call paid AI in preview');
check((await api('access')).value.remaining===0,'Free allowance exhausted');
const repeated = await api('orders',{requestId:ids[0],input});
check(repeated.value.id===free[0].value.id && repeated.value.state==='done','Idempotent result reload');
const fourth = await api('orders',{requestId:randomUUID(),input});
check(fourth.status===200 && fourth.value.state==='payment' && !fourth.value.free && fourth.value.paymentUrl===null,'Fourth is paid with live checkout disabled');
const otherCookies = cookies.get('tarot_visitor_v1'); const originalDeviceToken = deviceToken; cookies.delete('tarot_visitor_v1');
check((await api('access')).value.remaining===0,'Cookie deletion must not reset same-network allowance');
// Remove both independent browser identifiers to simulate a genuinely different browser.
cookies.delete('tarot_visitor_v1'); deviceToken = undefined;
check((await api(`orders/${fourth.value.id}`)).status===404,'Other browser identity cannot read order');
cookies.set('tarot_visitor_v1',otherCookies); deviceToken = originalDeviceToken;
const event = {id:`evt_test_${randomUUID()}`,type:'checkout.session.completed',livemode:false,data:{object:{id:`cs_test_${randomUUID()}`,livemode:false,payment_link:'plink_1UhWRB7qxQalnFPLzngzN5DD',payment_status:'paid',mode:'payment',currency:'eur',amount_total:499,client_reference_id:fourth.value.id}}};
const raw = JSON.stringify(event), t=Math.floor(Date.now()/1000);
const signed = {'stripe-signature':`t=${t},v1=${createHmac('sha256',config.hook).update(`${t}.${raw}`).digest('hex')}`};
check((await api('webhook',raw,{'stripe-signature':'t=1,v1=bad'})).status===400,'Forged webhook rejected');
check((await api(`orders/${fourth.value.id}`)).value.state==='payment','Forged webhook grants nothing');
check((await api('webhook',raw,signed)).status===200,'Signed test payment accepted');
const result=(await api(`orders/${fourth.value.id}`)).value;
check(result.state==='done' && result.paid && result.result.reading.direct.startsWith('BANDOMOJI'),'Automatic paid fulfillment');
check((await api('webhook',raw,signed)).status===200,'Duplicate webhook accepted idempotently');
check(JSON.stringify((await api(`orders/${fourth.value.id}`)).value.result)===JSON.stringify(result.result),'Replay does not regenerate reading');
const retry = await api(`orders/${fourth.value.id}/retry`,{});
check(retry.value.state==='done','Retry after success uses cache');
const csrf=await api('orders',{requestId:randomUUID(),input},{origin:'https://foreign.example'});
check(csrf.status===403,'CSRF rejected');
console.log(JSON.stringify({passed:true,checks:14,paidAIRequests:0,livePayments:0,freeQuestions:3,additionalQuestionRequiresPayment:true,automaticSignedTestFulfillment:true,replaySafe:true,cacheRestored:true,resetCookieBlocked:true,foreignReaderBlocked:true,csrfBlocked:true}));
process.exit(0);
