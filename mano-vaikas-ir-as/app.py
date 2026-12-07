import os, json, sqlite3, secrets, hashlib, re, urllib.request, urllib.parse, hmac
from datetime import datetime, date, timezone
from zoneinfo import ZoneInfo
from flask import Flask, request, jsonify, render_template, session, abort, redirect
from itsdangerous import URLSafeTimedSerializer, BadSignature
from astro import age, chart, synastry
from content import QUESTIONS, SECTIONS, PROMPT
from preview_text import make_preview
from country import country_code,country_name
from sample_report import make_sample

app=Flask(__name__)
app.secret_key=os.environ.get("SESSION_SECRET") or secrets.token_hex(32)
app.config.update(MAX_CONTENT_LENGTH=24000,SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE="Lax",SESSION_COOKIE_SECURE=os.getenv("COOKIE_SECURE")=="1")
signer=URLSafeTimedSerializer(app.secret_key,salt="birth-place")
CITIES=[("Vilnius","LT",54.6872,25.2797),("Kaunas","LT",54.8985,23.9036),("Klaipėda","LT",55.7033,21.1443),("Šiauliai","LT",55.9349,23.3137),("Panevėžys","LT",55.7348,24.3575),("Alytus","LT",54.3964,24.0414),("Marijampolė","LT",54.5599,23.3541),("Utena","LT",55.4976,25.5992),("Telšiai","LT",55.9833,22.2333),("Tauragė","LT",55.2522,22.2897)]
@app.after_request
def headers(r):
    r.headers["Cache-Control"]="no-store"
    r.headers["X-Content-Type-Options"]="nosniff"
    r.headers["Referrer-Policy"]="no-referrer"
    r.headers["Content-Security-Policy"]="default-src 'self'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    return r
@app.errorhandler(ValueError)
def bad(e): return jsonify(error=str(e)),400
@app.errorhandler(BadSignature)
def invalid(e): return jsonify(error="Dar kartą pasirink gimimo miestą."),400
@app.route("/")
def index(): return render_index()
def render_index(values=None, error="", choice_field="", choices=None, status=200):
    return render_template("index.html",questions=QUESTIONS,sections=SECTIONS,values=values or {},error=error,choice_field=choice_field,choices=choices or []),status
def form_person(who):
    raw={k:request.form.get(who+"_"+k,"").strip() for k in ("name","date","time","country","city","place_id","gender")}
    d=raw["date"].replace("-","")
    if len(d)==8 and d.isdigit(): raw["date"]=d[:4]+"-"+d[4:6]+"-"+d[6:]
    t=raw["time"].replace(":","")
    if len(t)==4 and t.isdigit(): raw["time"]=t[:2]+":"+t[2:]
    if request.form.get(who+"_unknown"): raw["time"]=""
    elif not raw["time"]: raise ValueError("Įrašyk gimimo laiką arba pažymėk, kad jo nežinai.")
    return raw
@app.post("/analysis")
def analysis_page():
    # Server-rendered demo: works without JavaScript, no payment or persistent storage.
    values=request.form.to_dict(flat=True)
    values["issues"]=request.form.getlist("issues")
    try:
        if not request.form.get("authority"): raise ValueError("Patvirtink, kad turi teisę pateikti duomenis.")
        data={"mother":form_person("mother"),"child":form_person("child"),"issues":values["issues"],"situation":request.form.get("situation","")[:1500]}
        m,c,a,mc,cc,s=calculate(data)
        report=make_sample(m,c,a,mc,cc,s,data)
        return render_template("analysis.html",report=report,notes=mc["notes"]+cc["notes"])
    except PlaceChoice as e:
        return render_index(values,"Patikslink gimimo miestą ir spausk mygtuką dar kartą.",e.who,e.choices,409)
    except ValueError as e:
        return render_index(values,str(e),status=400)
    except Exception:
        # Never log birth data or exception text from user input.
        return render_index(values,"Nepavyko apskaičiuoti analizės. Patikrink gimimo duomenis ir pabandyk dar kartą.",status=503)
def lookup_places(q,cc):
    q=q.strip()[:80]; cc=country_code(cc)
    if len(q)<2 or not re.fullmatch("[A-Z]{2}",cc): return []
    local=[dict(name=n,country=c,latitude=lat,longitude=lon,timezone="Europe/Vilnius") for n,c,lat,lon in CITIES if c==cc and q.casefold() in n.casefold()]
    if not local:
        # Only the city search text is sent; no personal names or birth dates.
        params=urllib.parse.urlencode(dict(name=q,count=10,language="lt",format="json",countryCode=cc))
        try:
            with urllib.request.urlopen("https://geocoding-api.open-meteo.com/v1/search?"+params,timeout=5) as r: data=json.load(r)
            local=[dict(name=x["name"],country=x["country_code"],latitude=x["latitude"],longitude=x["longitude"],timezone=x["timezone"],region=x.get("admin1","")) for x in data.get("results",[]) if x.get("country_code")==cc and x.get("timezone")]
        except Exception: raise ValueError("Miestų paieška laikinai neprieinama. Pabandyk dar kartą.")
    return local
def place_label(x): return ", ".join(filter(None,[x["name"],x.get("region"),country_name(x["country"])]))
def place_key(x): return hashlib.sha256(json.dumps(x,sort_keys=True,ensure_ascii=False).encode()).hexdigest()[:24]
@app.get("/api/places")
def places():
    local=lookup_places(request.args.get("q",""),request.args.get("country",""))
    return jsonify([{"label":place_label(x),"token":signer.dumps(x),"id":place_key(x)} for x in local])
class PlaceChoice(ValueError):
    def __init__(self,who,choices):
        self.who=who;self.choices=choices
@app.errorhandler(PlaceChoice)
def choice(e):
    return jsonify(error="Patikslink gimimo miestą – rastos kelios vietos.",field=e.who,choices=e.choices),409
def resolve_place(raw,who):
    if not raw.get("city"): return signer.loads(raw.get("place",""),max_age=7200)
    q=str(raw["city"]).strip()
    candidates=lookup_places(q,str(raw.get("country","")))
    if not candidates: raise ValueError("Nerastas "+("mamos" if who=="mother" else "vaiko")+" gimimo miestas. Patikrink pavadinimą ir šalį.")
    selected=raw.get("place_id","")
    if selected:
        match=next((x for x in candidates if place_key(x)==selected),None)
        if match: return match
    exact=[x for x in candidates if x["name"].casefold()==q.casefold()]
    if len(exact)==1: return exact[0]
    # Non-exact spelling or multiple same-name cities requires confirmation.
    options=exact or candidates
    raise PlaceChoice(who,[{"label":place_label(x),"id":place_key(x)} for x in options])
def person(raw,who):
    name=str(raw.get("name","")).strip()
    if not name or len(name)>80: raise ValueError("Įrašyk vardą.")
    d=date.fromisoformat(raw["date"])
    if d>datetime.now(ZoneInfo("Europe/Vilnius")).date() or d.year<1900: raise ValueError("Patikrink gimimo datą.")
    clock=raw.get("time","")
    if clock and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",clock): raise ValueError("Patikrink gimimo laiką.")
    p=resolve_place(raw,who)
    return {"name":name,"date":d.isoformat(),"time":clock,"place":p}
def calculate(data):
    m=person(data["mother"],"mother"); c=person(data["child"],"child")
    if date.fromisoformat(m["date"])>=date.fromisoformat(c["date"]): raise ValueError("Patikrink mamos ir vaiko gimimo datas.")
    a=age(c["date"],datetime.now(ZoneInfo("Europe/Vilnius")).date())
    mc,cc=chart(m),chart(c); s=synastry(mc,cc)
    return m,c,a,mc,cc,s
@app.post("/api/preview")
def preview():
    data=request.get_json(); m,c,a,mc,cc,s=calculate(data)
    result=make_preview(m,c,a,mc,cc,s,data)
    return jsonify(age=a,notes=mc["notes"]+cc["notes"],paid=False,**result)
@app.post("/api/sample")
def sample():
    data=request.get_json()
    if not data.get("synthetic_data_confirmed"): return jsonify(error="Pavyzdžiui naudok išgalvotus duomenis."),400
    m,c,a,mc,cc,s=calculate(data)
    result=make_sample(m,c,a,mc,cc,s,data)
    return jsonify(**result)
@app.post("/api/checkout")
def checkout():
    # Fail closed: production sale remains disabled until independent audit.
    return jsonify(error="Prekyba dar neaktyvi. Mokėjimų ir duomenų apsaugos auditas nebaigtas."),503
@app.get("/health")
def health(): return jsonify(status="preview",sales_enabled=False)
from commerce import init_commerce
init_commerce(app, calculate)
if __name__=="__main__": app.run(host="127.0.0.1",port=8080,debug=False)
