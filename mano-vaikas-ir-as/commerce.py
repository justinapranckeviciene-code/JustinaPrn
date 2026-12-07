"""Staging-only fulfillment. Never accept live-mode Stripe events or keys.
Persistent local staging database; production requires separately audited infrastructure."""
import os, json, sqlite3, secrets, hmac, hashlib, io, re, smtplib, html
from email.message import EmailMessage
from datetime import datetime, timezone, timedelta
from flask import request, session, jsonify, abort, redirect, send_file, Response
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from content import QUESTIONS, SECTIONS, PROMPT

PRICE=2999
def now(): return datetime.now(timezone.utc).isoformat()
def digest(s): return hashlib.sha256(s.encode()).hexdigest()
def db():
    path=os.getenv("STAGING_DB","./private-staging.sqlite3")
    con=sqlite3.connect(path,timeout=15)
    con.row_factory=sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("""CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, created TEXT NOT NULL, payload TEXT NOT NULL, stripe_session TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'pending', report TEXT, usage TEXT, recovery_hash TEXT, recovery_expires TEXT, email_sent INTEGER DEFAULT 0)""")
    return con
def stripe_client():
    import stripe
    k=os.getenv("STRIPE_TEST_SECRET_KEY","")
    if os.getenv("STAGING_CHECKOUT")!="1" or not k.startswith("sk_test_") or not os.getenv("STRIPE_TEST_WEBHOOK_SECRET"): abort(503,"Staging Stripe neaktyvus.")
    stripe.api_key=k
    return stripe
def owner_access():
    key=os.getenv("STAGING_OWNER_KEY","")
    if not key or len(key)<32 or not session.get("staging_owner"): abort(403)
def order_access(oid):
    owner_access()
    with db() as c:
        row=c.execute("SELECT * FROM orders WHERE id=?",(oid,)).fetchone()
    if not row or not hmac.compare_digest(row["owner_hash"],digest(session.get("staging_token",""))): abort(404)
    return row
def validate_report(r):
    if not isinstance(r,dict): raise ValueError("Invalid report object")
    if len(r.get("sections",[]))!=18 or [x.get("index") for x in r["sections"]]!=list(range(1,19)): raise ValueError("Invalid sections")
    if not all(isinstance(x.get("text"),str) and len(x["text"].strip())>=40 for x in r["sections"]): raise ValueError("Empty section")
    if len(r.get("dialogues",[]))!=10 or not all(all(isinstance(x.get(k),str) and x[k].strip() for k in ("situation","avoid","say","why")) for x in r["dialogues"]): raise ValueError("Invalid dialogues")
    if len(r.get("rules",[]))!=10 or not all(isinstance(x,str) and x.strip() for x in r["rules"]): raise ValueError("Invalid rules")
    if not isinstance(r.get("letter"),str) or len(r["letter"].strip())<80: raise ValueError("Invalid letter")
    return r
def generate(payload):
    # Explicit opt-in; no paid AI calls are made automatically in staging.
    if os.getenv("ALLOW_STAGING_AI")!="1": raise RuntimeError("AI generation disabled")
    from openai import OpenAI
    client=OpenAI()
    model=os.environ["OPENAI_MODEL"]
    context={"age":payload["age"],"gender":payload["gender"],"mother_chart":payload["mother_chart"],"child_chart":payload["child_chart"],"synastry":payload["synastry"],"issues":payload["issues"],"situation":payload["situation"],"sections":SECTIONS}
    result=client.chat.completions.create(model=model,messages=[{"role":"system","content":PROMPT},{"role":"user","content":json.dumps(context,ensure_ascii=False)}],response_format={"type":"json_object"})
    report=validate_report(json.loads(result.choices[0].message.content))
    usage=result.usage.model_dump() if result.usage else {}
    # Cost is computed only if explicit per-million USD input/output rates are configured.
    if os.getenv("AI_INPUT_USD_PER_M") and os.getenv("AI_OUTPUT_USD_PER_M"):
        usage["estimated_usd"]=(usage.get("prompt_tokens",0)*float(os.environ["AI_INPUT_USD_PER_M"])+usage.get("completion_tokens",0)*float(os.environ["AI_OUTPUT_USD_PER_M"]))/1e6
    return report,usage
def names(text,p): return text.replace("[MAMA]",p["mother_name"]).replace("[VAIKAS]",p["child_name"])
def pdf_bytes(payload,report,memo=False):
    font=os.getenv("PDF_FONT_PATH","/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    if not os.path.isfile(font): raise RuntimeError("Configure a Lithuanian Unicode PDF font")
    pdfmetrics.registerFont(TTFont("LT",font))
    styles=getSampleStyleSheet()
    body=ParagraphStyle("BodyLT",fontName="LT",fontSize=10.4,leading=16,textColor=HexColor("#40332d"),spaceAfter=9)
    title=ParagraphStyle("TitleLT",fontName="LT",fontSize=22,leading=29,textColor=HexColor("#75504b"),spaceAfter=18)
    heading=ParagraphStyle("HeadingLT",fontName="LT",fontSize=14,leading=20,textColor=HexColor("#75504b"),spaceBefore=15,spaceAfter=8)
    def para(s,style=body): return Paragraph(html.escape(names(s,payload)).replace("\n","<br/>"),style)
    out=io.BytesIO()
    story=[para("MANO VAIKAS IR AŠ",title),para(payload["mother_name"]+" ir "+payload["child_name"]),para("Analizės data: "+payload["date"]+" · Amžius: "+str(payload["age"]["years"])+" m., "+str(payload["age"]["months"]%12)+" mėn."),para("BANDOMOJI ANALIZĖ · mom_justina")]
    if memo:
        story.append(para("Dešimt auksinių taisyklių",heading))
        story += [para(str(i)+". "+x) for i,x in enumerate(report["rules"],1)]
    else:
        for i,s in enumerate(report["sections"],1):
            story.extend([para(str(i)+". "+SECTIONS[i-1][0],heading),para(s["text"])])
            if i==8:
                for n,d in enumerate(report["dialogues"],1):
                    story.extend([para(str(n)+". "+d["situation"],heading),para("Venk: "+d["avoid"]),para("Vietoj to: "+d["say"]),para("Kodėl: "+d["why"])])
            if i==17: story += [para(str(n)+". "+x) for n,x in enumerate(report["rules"],1)]
            if i==18: story.extend([para("Simbolinis laiškas, ne tikrų vaiko minčių perteikimas."),para(report["letter"])])
    SimpleDocTemplate(out,pagesize=A4,leftMargin=48,rightMargin=48,topMargin=48,bottomMargin=48).build(story)
    return out.getvalue()
def init_commerce(app,calculate):
    @app.post("/api/staging/login")
    def staging_login():
        key=os.getenv("STAGING_OWNER_KEY","")
        supplied=str((request.get_json(silent=True) or {}).get("key",""))
        if len(key)<32 or not hmac.compare_digest(key,supplied): abort(403)
        session.clear()
        session["staging_owner"]=True;session["staging_token"]=secrets.token_urlsafe(32)
        return jsonify(ok=True)
    @app.post("/api/staging/checkout")
    def test_checkout():
        owner_access(); stripe=stripe_client()
        if not os.getenv("SESSION_SECRET") or os.getenv("COOKIE_SECURE")!="1": abort(503,"Secure session configuration required")
        d=request.get_json(); m,c,a,mc,cc,s=calculate(d)
        # Never pass names or birth dates to the AI. Free text is intentionally excluded from
        # staging AI unless the owner supplies synthetic text; real data prohibited in this build.
        if not d.get("synthetic_data_confirmed"): abort(400,"Patvirtink, kad visi duomenys išgalvoti.")
        gender=d["child"].get("gender","neutral")
        if gender not in ("female","male","neutral"): abort(400)
        situation=str(d.get("situation",""))[:1500]
        for n in (m["name"],c["name"]): situation=re.sub(re.escape(n),"[VARDAS]",situation,flags=re.I)
        payload={"mother_name":m["name"],"child_name":c["name"],"age":a,"gender":gender,"mother_chart":mc,"child_chart":cc,"synastry":s,"issues":[x for x in d.get("issues",[]) if x in QUESTIONS],"situation":situation,"date":datetime.now(timezone.utc).date().isoformat()}
        oid=secrets.token_urlsafe(24)
        with db() as con: con.execute("INSERT INTO orders(id,owner_hash,created,payload) VALUES(?,?,?,?)",(oid,digest(session["staging_token"]),now(),json.dumps(payload,ensure_ascii=False)))
        origin=os.environ["STAGING_PUBLIC_ORIGIN"].rstrip("/")
        cs=stripe.checkout.Session.create(mode="payment",line_items=[{"price_data":{"currency":"eur","unit_amount":PRICE,"product_data":{"name":"MANO VAIKAS IR AŠ – TEST"}},"quantity":1}],success_url=origin+"/staging/order/"+oid,cancel_url=origin+"/",client_reference_id=oid,metadata={"order_id":oid},idempotency_key="child-staging-"+oid)
        if cs.livemode: abort(500)
        with db() as con: con.execute("UPDATE orders SET stripe_session=? WHERE id=?",(cs.id,oid))
        return jsonify(checkout_url=cs.url,order_id=oid)
    @app.post("/api/staging/webhook")
    def webhook():
        stripe=stripe_client()
        try: event=stripe.Webhook.construct_event(request.get_data(),request.headers.get("Stripe-Signature",""),os.environ["STRIPE_TEST_WEBHOOK_SECRET"])
        except Exception: return "",400
        if event["livemode"]: return "",400
        if event["type"] not in ("checkout.session.completed","checkout.session.async_payment_succeeded"): return "",200
        obj=event["data"]["object"]
        oid=obj.get("metadata",{}).get("order_id")
        if obj.get("payment_status")!="paid" or obj.get("amount_total")!=PRICE or obj.get("currency")!="eur" or obj.get("client_reference_id")!=oid or obj.get("livemode"): return "",400
        with db() as con:
            row=con.execute("SELECT stripe_session,state FROM orders WHERE id=?",(oid,)).fetchone()
            if not row or row["stripe_session"]!=obj["id"]: return "",400
            con.execute("UPDATE orders SET state='paid' WHERE id=? AND state='pending'",(oid,))
        return "",200
    @app.get("/staging/order/<oid>")
    def status(oid):
        r=order_access(oid)
        return jsonify(state=r["state"],has_report=bool(r["report"]),test=True)
    @app.post("/api/staging/order/<oid>/generate")
    def fulfill(oid):
        order_access(oid)
        if os.getenv("ALLOW_STAGING_AI")!="1": abort(503,"AI test disabled")
        with db() as con:
            changed=con.execute("UPDATE orders SET state='generating' WHERE id=? AND state='paid'",(oid,)).rowcount
        if not changed: return jsonify(error="Ataskaita jau generuojama, parengta arba mokėjimas nepatvirtintas."),409
        r=order_access(oid)
        try:
            report,usage=generate(json.loads(r["payload"]))
            with db() as con: con.execute("UPDATE orders SET state='complete',report=?,usage=? WHERE id=? AND state='generating'",(json.dumps(report,ensure_ascii=False),json.dumps(usage),oid))
        except Exception:
            # No automatic retry: paid AI failure may have consumed tokens. Owner must investigate.
            with db() as con: con.execute("UPDATE orders SET state='generation_failed' WHERE id=? AND state='generating'",(oid,))
            return jsonify(error="Generavimas nepavyko; automatinis pakartojimas išjungtas."),502
        return jsonify(state="complete",usage=usage)
    @app.get("/api/staging/order/<oid>/report")
    def report(oid):
        r=order_access(oid)
        if r["state"]!="complete" or not r["report"]: abort(404)
        p=json.loads(r["payload"]); result=json.loads(r["report"])
        return Response(names(json.dumps(result,ensure_ascii=False),p),content_type="application/json; charset=utf-8")
    @app.get("/api/staging/order/<oid>/pdf")
    def pdf(oid):
        r=order_access(oid)
        if r["state"]!="complete" or not r["report"]: abort(404)
        memo=request.args.get("memo")=="1"
        return send_file(io.BytesIO(pdf_bytes(json.loads(r["payload"]),json.loads(r["report"]),memo)),mimetype="application/pdf",as_attachment=request.args.get("view")!="1",download_name="auksines-taisykles.pdf" if memo else "mano-vaikas-ir-as.pdf")
    @app.delete("/api/staging/order/<oid>")
    def remove(oid):
        order_access(oid)
        with db() as con: con.execute("DELETE FROM orders WHERE id=?",(oid,))
        return "",204
