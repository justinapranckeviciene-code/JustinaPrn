import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { drawCards, cardImageRotation, DECK, SPREAD_POSITIONS, type DrawnCard } from "@/lib/tarot/deck";
import type { Reading, InterpretResult } from "@/lib/tarot/contracts";

import { getPublicConfig } from "@/lib/public-config.functions";

export const Route = createFileRoute("/")({
  loader: () => getPublicConfig(),
  head: () => ({
    meta: [
      { title: "mom_justina – atsakymas į tavo klausimą" },
      {
        name: "description",
        content:
          "Užduok klausimą, ištrauk tris Rider–Waite–Smith Taro kortas ir gauk interpretaciją lietuviškai.",
      },
      { property: "og:title", content: "mom_justina – atsakymas į tavo klausimą" },
      {
        property: "og:description",
        content: "Pirmi 3 klausimai nemokami, kiekvienas kitas – 4,99 €. Trijų kortų Taro ritualas su klasikinėmis Rider–Waite–Smith kortomis.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

type OrderView = {
  id: string; input: { question: string; cards: { id: string }[] };
  state: string; free: boolean; paid: boolean; retryable: boolean;
  paymentUrl: string | null; result?: InterpretResult;
};
type OwnerBudget = {month:string; limit:number; spent:number; reserved:number; remaining:number; requests:number; fault:boolean; reviewUntil:string};
type Access = { ownerBudget?: OwnerBudget | null; ownerAccess?:boolean; remaining: number; ready: boolean; preview: boolean; authRequired?: boolean; signedIn?: boolean; email?: string; loginPending?: boolean; loginRequestedAt?: number | null; testAuth?: boolean; rememberedEmail?: string | null };
type AiState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; reading: Reading }
  | { status: "error"; message: string; retryable: boolean };

async function api<T>(path: string, body?: unknown): Promise<T> {
  let deviceToken = '';
  try { deviceToken = localStorage.getItem('tarot-device-v1') ?? ''; } catch { /* cookie remains available */ }
  const r = await fetch(`/api/tarot/${path}`, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
    headers: { ...(deviceToken ? { 'x-tarot-device': deviceToken } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = await r.json();
  if (r.ok && typeof value.deviceToken === 'string') {
    try { localStorage.setItem('tarot-device-v1', value.deviceToken); } catch { /* cookie remains available */ }
  }
  if (!r.ok) throw new Error(value.error || 'Paslauga laikinai nepasiekiama.');
  return value as T;
}
function Index() {
  const { coffeeUrl } = Route.useLoaderData();
  const [access, setAccess] = useState<Access | null>(null);
  const [email, setEmail] = useState('');
  const [loginStatus, setLoginStatus] = useState('');
  const [paymentCopyStatus, setPaymentCopyStatus] = useState('');
  const [loginLinkFailed,setLoginLinkFailed] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginCode, setLoginCode] = useState('');
  const [emailSent, setEmailSent] = useState(false);
  const [differentAccount,setDifferentAccount] = useState(false);
  const [question, setQuestion] = useState("");
  const [cards, setCards] = useState<DrawnCard[] | null>(null);
  const [flipped, setFlipped] = useState<boolean[]>([]);
  const [ai, setAi] = useState<AiState>({ status: "idle" });
  const [order, setOrder] = useState<OrderView | null>(null);
  const busy = useRef(false);
  const requestId = useRef<string | null>(null);
  const aiReady = access?.ready ?? false;
  const valid = question.trim().length >= 3;
  const allFlipped = cards !== null && flipped.every(Boolean);

  function remember(value: OrderView) {
    setOrder(value);
    try { localStorage.setItem('tarot-order-v1', value.id); } catch { /* cookies still protect the order */ }
    if (value.result?.ok) setAi({ status: 'done', reading: value.result.reading });
    else if (value.state === 'error') setAi({ status: 'error', message: value.result && !value.result.ok ? value.result.error : 'Pabandyk dar kartą.', retryable: value.retryable });
    else if (['ready', 'running', 'created'].includes(value.state)) setAi({ status: 'loading' });
    else setAi({ status: 'idle' });
  }
  async function refreshAccess() { setAccess(await api('access')); }
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const a = await api<Access>('access');
        if (!active) return;
        setAccess(a);
        setEmailSent(Boolean(a.loginPending));
        const query=new URLSearchParams(window.location.search);
        const fragment=new URLSearchParams(window.location.hash.slice(1));
        const login=query.get('login');
        // Inspect only failure markers; never display provider descriptions or URL credentials.
        const failed=login==='failed' || [query,fragment].some(p=>p.has('error') || p.has('error_code'));
        if (login || failed) {
          setLoginLinkFailed(failed);
          window.history.replaceState(null, '', '/');
          setLoginStatus(failed ? '' : 'El. paštas patvirtintas.');
          try {
            const draft = JSON.parse(sessionStorage.getItem('tarot-login-draft') ?? 'null');
            sessionStorage.removeItem('tarot-login-draft');
            if (draft && typeof draft.question === 'string') {
              setQuestion(draft.question.slice(0, 500));
              if (Array.isArray(draft.cards) && draft.cards.length === 3 && draft.cards.every((id: unknown) => DECK.some(c => c.id === id))) {
                setCards(draft.cards.map((id: string, i: number) => ({ ...DECK.find(c => c.id === id)!, position: SPREAD_POSITIONS[i]! })));
                setFlipped([true, true, true]);
              }
            }
          } catch { /* the saved draft is optional */ }
        }
        let saved: string | null = null;
        try { saved = localStorage.getItem('tarot-order-v1'); } catch { /* storage is optional */ }
        if (saved && /^[a-f0-9]{64}$/.test(saved)) {
          const value = await api<OrderView>(`orders/${saved}`);
          if (!active) return;
          setQuestion(value.input.question);
          setCards(value.input.cards.map((c, i) => ({ ...DECK.find(d => d.id === c.id)!, position: SPREAD_POSITIONS[i]! })));
          setFlipped([true, true, true]);
          remember(value);
        }
      } catch (e) { if (active) setAi({ status: 'error', message: e instanceof Error ? e.message : 'Pabandyk vėliau.', retryable: false }); }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!order || !['payment', 'ready', 'running', 'created'].includes(order.state)) return;
    let active = true;
    const timer = setInterval(() => {
      if (busy.current) return;
      busy.current = true;
      void api<OrderView>(`orders/${order.id}`).then(value => {
        if (active) remember(value);
      }).catch(() => { /* keep the saved question and resume when connectivity returns */ }).finally(() => { busy.current = false; });
    }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [order?.id, order?.state]);

  async function sendLogin() {
    if (loginBusy) return;
    setLoginBusy(true); setLoginStatus('');
    try {
      try { sessionStorage.setItem('tarot-login-draft', JSON.stringify({ question, cards: cards?.map(c => c.id) })); } catch { /* continue with the first-party cookie */ }
      await api('auth/start', { email: email.trim() });
      setEmailSent(true); setLoginCode('');setLoginLinkFailed(false);await refreshAccess().catch(()=>{});
      setLoginStatus('Laiškas išsiųstas.');
    } catch (e) { setLoginStatus(e instanceof Error ? e.message : 'Laiško išsiųsti nepavyko.'); }
    finally { setLoginBusy(false); }
  }
  async function submitLoginCode() {
    if (loginBusy || !/^\d{8}$/.test(loginCode)) return;
    setLoginBusy(true); setLoginStatus('');
    try {
      await api('auth/complete', { code: loginCode });
      try { sessionStorage.removeItem('tarot-login-draft'); } catch { /* optional draft */ }
      setEmailSent(false); setLoginCode(''); setLoginStatus('Prisijungei šiame TARO lange.');
      await refreshAccess();
    } catch (e) { setLoginStatus(e instanceof Error ? e.message : 'Nepavyko patvirtinti kodo.'); }
    finally { setLoginBusy(false); }
  }
  async function resumeAccount() {
    if(loginBusy)return;setLoginBusy(true);setLoginStatus('');
    try {await api('auth/resume',{});await refreshAccess();setEmailSent(false);setDifferentAccount(false);setLoginStatus('Prisijungei be naujo kodo.');}
    catch(e){setLoginStatus(e instanceof Error?e.message:'Patvirtink el. paštą iš naujo.');setDifferentAccount(true);}
    finally{setLoginBusy(false);}
  }
  async function forgetAccount() {
    if(busy.current || (order?.paid && order.state!=='done') || loginBusy)return;
    setLoginBusy(true);
    try {await api('auth/forget',{});reset();setEmailSent(false);setDifferentAccount(false);setLoginCode('');setEmail('');await refreshAccess();setLoginStatus('Paskyra šiame įrenginyje pamiršta.');}
    catch(e){setLoginStatus(e instanceof Error?e.message:'Pabandyk dar kartą.');}
    finally{setLoginBusy(false);}
  }
  async function signOut() {
    if (busy.current || (order?.paid && order.state !== 'done')) return;
    await api('auth/logout', {}); reset(); setEmailSent(false);setDifferentAccount(false);setLoginStatus('');await refreshAccess();
  }
  function start() {
    if (!valid || busy.current) return;
    requestId.current = crypto.randomUUID();
    setOrder(null);
    const drawn = drawCards();
    setCards(drawn); setFlipped(drawn.map(() => false)); setAi({ status: 'idle' });
  }
  async function runInterpretation() {
    if (!cards || !aiReady || busy.current || (access?.authRequired && !access.signedIn && !order)) return;
    busy.current = true; setAi({ status: 'loading' });
    try {
      requestId.current ??= crypto.randomUUID();
      const value = order?.state === 'error'
        ? await api<OrderView>(`orders/${order.id}/retry`, {})
        : await api<OrderView>('orders', { requestId: requestId.current, input: { question, cards: cards.map(c => ({ id: c.id })) } });
      remember(value);
      await refreshAccess();
    } catch (e) {
      setAi({ status: 'error', message: e instanceof Error ? e.message : 'Nepavyko susisiekti su serveriu.', retryable: true });
    } finally { busy.current = false; }
  }
  function reset() {
    if (busy.current || (order?.paid && order.state !== 'done')) return;
    setCards(null); setFlipped([]); setQuestion(''); setOrder(null); requestId.current = null; setAi({ status: 'idle' });
    try { localStorage.removeItem('tarot-order-v1'); } catch { /* optional */ }
    void refreshAccess().catch(() => {});
  }

  return (
    <main className="bg-ritual min-h-screen px-4 pb-28 pt-10 sm:px-6">
      <div className="mx-auto max-w-xl">
        <header className="text-center">
          <p className="text-[11px] tracking-[0.3em] text-gold">✦ mom_justina ✦</p>
          <h1 className="mt-3 font-display text-4xl leading-tight sm:text-5xl">
            Atsakymas į tavo klausimą
          </h1>
          <div className="ornament mx-auto mt-4 w-40" aria-hidden />
        </header>

        {loginLinkFailed && <aside role="alert" className="mt-5 rounded-xl border border-gold/40 bg-card p-4 text-sm">
          <p className="font-medium text-gold">Nuoroda nebegalioja</p>
          <p className="mt-1 text-muted-foreground">Atidaryk naujausią laišką ir grįžk į pradinį TARO langą.</p>
        </aside>}
        <p className="mt-5 text-center text-sm text-gold">Pirmi 3 klausimai nemokami. Kiekvienas kitas – 4,99 €.</p>
        {access && (!access.authRequired || access.signedIn) && <p className="mt-2 text-center text-sm text-muted-foreground">{access.ownerAccess ? 'Savininkės prieiga · be apmokėjimo' : `Liko nemokamų klausimų: ${access.remaining} iš 3.`}</p>}
        {access?.ownerAccess && !access.preview && <details className="mt-4 rounded-xl border border-gold/30 bg-card/60 p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-gold">Mano TARO statistika</summary>
          {access.ownerBudget ? <div className="mt-3 space-y-2">
            <p>Mėnuo: {access.ownerBudget.month}</p>
            <p>AI užklausos su patvirtinta apskaita: <strong>{access.ownerBudget.requests}</strong></p>
            <p>Vidinė mėnesio riba: {(access.ownerBudget.limit/1e6).toFixed(2)} €</p>
            <p>Apskaityta: {(access.ownerBudget.spent/1e6).toFixed(2)} €</p>
            <p>Rezervuota: {(access.ownerBudget.reserved/1e6).toFixed(2)} €</p>
            <p className="text-gold">Liko vidiniame biudžete: <strong>{(access.ownerBudget.remaining/1e6).toFixed(2)} €</strong></p>
            {access.ownerBudget.fault && <p role="alert">AI apskaita sustabdyta – reikalinga techninė patikra.</p>}
            <p className="text-xs text-muted-foreground">Tai vidinė apskaita, ne faktinis OpenAI sąskaitos kreditas ar unikalių lankytojų skaičius.</p>
          </div> : <p className="mt-3 text-muted-foreground">Apskaitos duomenų nepavyko gauti.</p>}
          <button type="button" className="mt-3 text-gold underline" onClick={()=>void refreshAccess().catch(()=>{})}>Atnaujinti statistiką</button>
        </details>}
        {access?.preview && <p className="mt-3 text-center text-sm text-gold">BANDOMOJI VERSIJA. {access.testAuth ? 'Laiškai imituojami. ' : ''}AI užklausos ir tikri mokėjimai nevykdomi.</p>}
        {access?.authRequired && (
          <section className="mt-5 rounded-xl border border-gold/30 bg-card/60 p-4 text-sm" aria-label="El. pašto patvirtinimas">
            {access.signedIn ? <>
              <div className="flex items-center justify-between gap-3"><p>El. paštas patvirtintas: {access.email}</p><button className="text-gold underline" onClick={() => void signOut()} disabled={ai.status === 'loading' || Boolean(order?.paid && order.state !== 'done')}>Atsijungti</button></div>
              <p className="mt-3 text-xs text-muted-foreground">Paskyra prisiminta šiame įrenginyje iki 30 dienų. Grįžus galėsi tęsti be naujo kodo.</p>
              <button className="mt-2 text-xs text-gold underline" onClick={() => void forgetAccount()} disabled={loginBusy || ai.status==='loading' || Boolean(order?.paid && order.state!=='done')}>Pamiršti paskyrą šiame įrenginyje</button>
            </> : access.rememberedEmail && !differentAccount && !emailSent ? <>
              <p className="font-display text-xl text-gold">Sugrįžai į TARO</p>
              <p className="mt-2 text-muted-foreground">Šis įrenginys prisimena tavo patvirtintą paskyrą. Naujo kodo nereikia.</p>
              <Button className="mt-4 w-full" onClick={() => void resumeAccount()} disabled={loginBusy}>{loginBusy?'JUNGIAMA…':`TĘSTI KAIP ${access.rememberedEmail}`}</Button>
              <button className="mt-3 w-full text-gold underline" onClick={() => {setDifferentAccount(true);setLoginStatus('');}} disabled={loginBusy}>Prisijungti kitu el. paštu</button>
              <button className="mt-3 w-full text-xs text-muted-foreground underline" onClick={() => void forgetAccount()} disabled={loginBusy}>Pamiršti paskyrą šiame įrenginyje</button>
            </> : <>
              <p className="font-display text-xl text-gold">{emailSent ? 'Patvirtink el. paštą' : 'Prisijunk prie TARO'}</p>
              <p className="mt-2 text-muted-foreground">{emailSent ? 'Naujausiame laiške spausk „Log In“. Atsidariusiame puslapyje rodomą kodą įvesk čia.' : 'Įvesk el. paštą — atsiųsime prisijungimo nuorodą.'}</p>
              {emailSent && access.loginRequestedAt && <p className="mt-2 text-xs text-muted-foreground">Laiško užsakymo laikas: {new Date(access.loginRequestedAt).toLocaleTimeString('lt-LT',{hour:'2-digit',minute:'2-digit'})}</p>}
              {!emailSent ? <form className="mt-3 space-y-3" onSubmit={e => { e.preventDefault(); void sendLogin(); }}>
                <label htmlFor="login-email" className="block">Tavo el. paštas</label>
                <input id="login-email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} className="min-h-11 w-full rounded-md border border-border bg-card px-3 text-base" />
                <Button type="submit" className="w-full" disabled={loginBusy}>{loginBusy ? 'SIUNČIAMA…' : 'GAUTI LAIŠKĄ'}</Button>
              </form> : <form className="mt-3 space-y-3" onSubmit={e => { e.preventDefault(); void submitLoginCode(); }}>
                <label htmlFor="login-code" className="block">Įvesk 8 skaitmenų kodą</label>
                <input id="login-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" required maxLength={8} value={loginCode} onChange={e => setLoginCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 8))} className="min-h-12 w-full rounded-md border border-border bg-card px-3 text-center font-mono text-2xl tracking-widest" />
                <Button type="submit" className="w-full" disabled={loginBusy || loginCode.length !== 8}>{loginBusy ? 'TIKRINAMA…' : 'PATVIRTINTI IR TĘSTI'}</Button>
                <button type="button" className="w-full text-gold underline" disabled={loginBusy} onClick={() => { setEmailSent(false); setLoginStatus(''); setLoginCode(''); }}>Siųsti naują laišką arba pakeisti el. paštą</button>
              </form>}
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="flex min-h-11 cursor-pointer list-none items-center text-gold underline underline-offset-4">Nerandi laiško?</summary>
                <p className="leading-relaxed">Patikrink šlamšto aplanką. Jei Gmail slepia turinį, laiško apačioje spausk <strong>„Rodyti citatą“</strong> arba <strong>„…“</strong>, tada <strong>„Log In“</strong>. Naudok tik naujausią „Taro Mom Justina“ laišką — naujas užsakymas pakeičia seną nuorodą.</p>
              </details>
            </>}
            {loginStatus && <p className="mt-3 text-muted-foreground" role="status">{loginStatus}</p>}
          </section>
        )}
        {!aiReady && (
          <p
            role="status"
            className="mt-6 rounded-lg border border-gold/30 bg-card/60 p-3 text-center text-sm text-muted-foreground"
          >
            {access ? "Vykdomi techniniai darbai. Pabandyk vėliau." : "Tikrinama klausimų prieiga…"}
          </p>
        )}

        {!cards && ai.status === 'error' && <p role="alert" className="mt-5 text-sm text-destructive">{ai.message}</p>}
        {!cards ? (
          <section className="mt-10 space-y-4">
            <div className="mx-auto flex max-w-xs justify-center -space-x-8" aria-hidden>
              {[-10, 0, 10].map((r) => (
                <div
                  key={r}
                  style={{ transform: `rotate(${r}deg)` }}
                  className="card-back card-frame flex aspect-[11/19] w-20 items-center justify-center rounded-lg"
                >
                  <span className="font-display text-2xl text-gold">✦</span>
                </div>
              ))}
            </div>
            <label htmlFor="q" className="block pt-4 font-display text-2xl">
              Tavo klausimas
            </label>
            <Textarea
              id="q"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={500}
              rows={4}
              placeholder="Pvz.: Ar verta šį rudenį keisti darbą?"
              className="bg-card/80 text-base"
            />
            <Button
              className="w-full glow tracking-wider"
              size="lg"
              disabled={!valid}
              onClick={start}
            >
              IŠTRAUKTI KORTAS
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Trys kortos iš visos 78 kortų Taro kaladės.
            </p>
          </section>
        ) : (
          <section className="mt-8">
            <p className="text-center font-display text-xl italic text-muted-foreground">
              „{question}“
            </p>
            <div className="mt-6 grid grid-cols-3 gap-2.5 sm:gap-4">
              {cards.map((c, i) => (
                <TarotCardView
                  key={c.id}
                  card={c}
                  flipped={!!flipped[i]}
                  onFlip={() => setFlipped((f) => f.map((v, j) => (j === i ? true : v)))}
                />
              ))}
            </div>

            {!allFlipped && (
              <p className="mt-6 text-center text-sm text-muted-foreground">
                Paliesk kortas, kad jas atverstum.
              </p>
            )}

            {allFlipped && ai.status === "idle" && !order?.paymentUrl && order?.state !== "payment" && (
              <Button
                className="mt-8 w-full glow tracking-wider"
                size="lg"
                onClick={runInterpretation}
                disabled={!aiReady || Boolean(access?.authRequired && !access.signedIn)}
              >
                {access?.authRequired && !access.signedIn ? "PIRMIAUSIA PATVIRTINK EL. PAŠTĄ" : aiReady ? (access?.ownerAccess ? "GAUTI INTERPRETACIJĄ" : access?.remaining ? "GAUTI NEMOKAMĄ INTERPRETACIJĄ" : "TĘSTI · 4,99 €") : "AI INTERPRETACIJOS RUOŠIAMOS"}
              </Button>
            )}
            {order?.state === 'payment' && (
              <div className="mt-8 rounded-xl border border-gold/40 bg-card/60 p-5 text-center" role="status">
                <p>Nemokami klausimai išnaudoti. Viena interpretacija – 4,99 €.</p>
                <p className="mt-2 text-sm text-muted-foreground">Klausimas ir kortos išsaugoti. Po patvirtinto apmokėjimo atsakymas bus paruoštas automatiškai. Tai vienkartinis mokėjimas.</p>
                {order.paymentUrl ? <>
                  <a href={order.paymentUrl} className="mt-4 inline-flex min-h-12 w-full items-center justify-center rounded-md bg-primary px-5 font-semibold text-primary-foreground">APMOKĖTI 4,99 €</a>
                  <details className="mt-3 text-xs text-muted-foreground">
                    <summary className="cursor-pointer text-gold underline">Mokėjimo langas neatsidaro?</summary>
                    <p className="mt-2">Jei Instagram naršyklė neatidaro Stripe, nukopijuok šią nuorodą ir atidaryk Chrome arba Safari. Apmokėjusi sugrįžk į šį TARO langą – klausimas čia išsaugotas. Nemokėk antrą kartą.</p>
                    <input aria-label="Mokėjimo nuoroda" readOnly value={order.paymentUrl} onFocus={e=>e.currentTarget.select()} className="mt-2 w-full rounded-md border border-border bg-card px-2 py-2 text-xs" />
                    <button type="button" className="mt-2 text-gold underline" onClick={async()=>{try{await navigator.clipboard.writeText(order.paymentUrl!);setPaymentCopyStatus('Nuoroda nukopijuota.');}catch{setPaymentCopyStatus('Pažymėk nuorodą ir nukopijuok ranka.');}}}>Kopijuoti mokėjimo nuorodą</button>
                    <p role="status">{paymentCopyStatus}</p>
                  </details>
                </> : <p className="mt-4 text-sm">{access?.preview ? 'Bandomoji versija: tikri mokėjimai išjungti.' : 'Mokėjimas laikinai nepasiekiamas. Klausimas išsaugotas – grįžk vėliau.'}</p>}
              </div>
            )}
            {order?.paid && ai.status !== 'done' && <p className="mt-4 text-center text-sm text-gold">Apmokėta. Dar kartą mokėti nereikia. Šis mokėjimas skirtas išsaugotam klausimui.</p>}
            {ai.status === "loading" && (
              <div className="mt-8 text-center" role="status">
                <p className="text-sm text-gold animate-pulse">Skaitomos kortos…</p>
                <p className="mt-1 text-xs text-muted-foreground">Tai gali užtrukti iki minutės.</p>
              </div>
            )}
            {ai.status === "error" && (
              <div
                role="alert"
                className="mt-8 rounded-lg border border-destructive/60 bg-card p-4 text-sm"
              >
                <p className="font-medium text-destructive">
                  {ai.message.startsWith("Vykdomi techniniai darbai.")
                    ? "Vykdomi techniniai darbai"
                    : "Interpretacijos gauti nepavyko"}
                </p>
                <p className="mt-1 text-muted-foreground">
                  {ai.message.startsWith("Vykdomi techniniai darbai.")
                    ? "TARO atsakymai laikinai nepasiekiami. Pabandyk vėliau."
                    : ai.message}{" "}
                  Tavo kortos išsaugotos.
                </p>
                {ai.retryable && (
                  <Button variant="outline" className="mt-3 w-full" onClick={runInterpretation}>
                    Bandyti dar kartą
                  </Button>
                )}
              </div>
            )}
            {ai.status === "done" && <ReadingView reading={ai.reading} />}

            <Button
              className="mt-8 h-14 w-full border border-gold/50 text-base font-semibold uppercase tracking-wide shadow-lg shadow-black/20"
              onClick={reset}
              disabled={ai.status === "loading" || Boolean(order?.paid && order.state !== "done")}
            >
              Užduoti kitą klausimą
            </Button>
          </section>
        )}
        <footer className="mt-10 border-t border-border pt-6 text-center">
          {coffeeUrl ? (
            <a
              href={coffeeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${access?.authRequired && !access.signedIn ? '' : 'fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-50 sm:right-6'} inline-flex min-h-11 max-w-[calc(100vw-2rem)] items-center justify-center rounded-full border border-gold/60 bg-card px-5 py-2 text-sm text-gold shadow-[0_4px_24px_rgba(0,0,0,0.35)] transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold`}
            >
              ☕ Pavaišink mane kava
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="min-h-11 rounded-md border border-border px-5 py-2 text-sm text-muted-foreground"
            >
              ☕ Pavaišink mane kava
            </button>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Energetiniai mainai ✧ Tavo palaikymas padeda man kurti.
          </p>
        </footer>
      </div>
    </main>
  );
}

export function TarotCardView({
  card,
  flipped,
  onFlip,
}: {
  card: DrawnCard;
  flipped: boolean;
  onFlip: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  return (
    <div className="flex flex-col items-center text-center">
      <p className="mb-2 flex min-h-8 items-end justify-center text-[10px] uppercase leading-tight tracking-wider text-gold sm:text-[11px]">
        {card.position}
      </p>
      <button
        type="button"
        aria-label={flipped ? card.name : `Atversti kortą: ${card.position}`}
        onClick={onFlip}
        className="flip block aspect-[11/19] w-full"
      >
        <div className={`flip-inner h-full w-full ${flipped ? "is-flipped" : ""}`}>
          <div className="flip-face card-back card-frame flex items-center justify-center rounded-lg">
            <span className="font-display text-3xl text-gold">✦</span>
          </div>
          <div className="flip-face flip-front card-frame overflow-hidden rounded-lg bg-card">
            {imgFailed ? (
              <div
                className="flex h-full flex-col items-center justify-center p-2"
              >
                <span className="font-display text-base leading-tight">{card.name}</span>
              </div>
            ) : (
              <img
                src={card.image}
                alt={card.nameEn}
                loading="eager"
                onError={() => setImgFailed(true)}
                className="h-full w-full object-contain"
                style={{ transform: `rotate(${cardImageRotation()}deg)` }}
              />
            )}
          </div>
        </div>
      </button>
      <div
        className={`mt-2 min-h-12 transition-opacity duration-500 ${flipped ? "opacity-100" : "opacity-0"}`}
        aria-hidden={!flipped}
      >
        <p className="font-display text-sm leading-tight sm:text-base">{card.name}</p>
        {card.id === "major-12" && (
          <span className="sr-only">
            Pakaruoklio paveiksle žmogus kabo galva žemyn.
          </span>
        )}
      </div>
    </div>
  );
}

function ReadingView({ reading }: { reading: Reading }) {
  const blocks: [string, string][] = [
    ["Atsakymas", reading.direct],
    ["Kortų istorija", reading.story],
    ["Kitas žingsnis", reading.next],
    ["Atsargiai", reading.caution],
  ];
  return (
    <article className="mt-8 space-y-5 rounded-xl border border-border bg-card/60 p-5">
      {blocks.map(([t, b]) => (
        <div key={t}>
          <h2 className="font-display text-xl text-gold">{t}</h2>
          <p className="mt-1 text-sm leading-relaxed">{b}</p>
        </div>
      ))}
      {reading.followups.length > 0 && (
        <div>
          <h2 className="font-display text-xl text-gold">Galima paklausti toliau</h2>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {reading.followups.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Taro – apmąstymų įrankis, ne garantuota prognozė.
      </p>
    </article>
  );
}
