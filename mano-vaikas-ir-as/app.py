import os, json, sqlite3, secrets, hashlib, re, urllib.request, urllib.parse, hmac
from datetime import datetime, date, timezone
from zoneinfo import ZoneInfo
from flask import Flask, request, jsonify, render_template, session, abort, redirect
from itsdangerous import URLSafeTimedSerializer, BadSignature
from astro import age, chart, synastry
from content import QUESTIONS, SECTIONS, PROMPT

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
def index(): return render_template("index.html",questions=QUESTIONS,sections=SECTIONS)
@app.get("/api/places")
def places():
    q=request.args.get("q","").strip()[:80]; cc=request.args.get("country","").strip().upper()
    if len(q)<2 or not re.fullmatch("[A-Z]{2}",cc): return jsonify([])
    local=[dict(name=n,country=c,latitude=lat,longitude=lon,timezone="Europe/Vilnius") for n,c,lat,lon in CITIES if c==cc and q.casefold() in n.casefold()]
    if not local:
        # Only the city search text is sent; no personal names or birth dates.
        params=urllib.parse.urlencode(dict(name=q,count=10,language="lt",format="json",countryCode=cc))
        try:
            with urllib.request.urlopen("https://geocoding-api.open-meteo.com/v1/search?"+params,timeout=5) as r: data=json.load(r)
            local=[dict(name=x["name"],country=x["country_code"],latitude=x["latitude"],longitude=x["longitude"],timezone=x["timezone"],region=x.get("admin1","")) for x in data.get("results",[]) if x.get("country_code")==cc and x.get("timezone")]
        except Exception: return jsonify(error="Miestų paieška laikinai neprieinama."),503
    return jsonify([{"label":", ".join(filter(None,[x["name"],x.get("region"),x["country"]])),"token":signer.dumps(x)} for x in local])
def person(raw):
    name=str(raw.get("name","")).strip()
    if not name or len(name)>80: raise ValueError("Įrašyk vardą.")
    d=date.fromisoformat(raw["date"])
    if d>datetime.now(ZoneInfo("Europe/Vilnius")).date() or d.year<1900: raise ValueError("Patikrink gimimo datą.")
    clock=raw.get("time","")
    if clock and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",clock): raise ValueError("Patikrink gimimo laiką.")
    p=signer.loads(raw.get("place",""),max_age=7200)
    return {"name":name,"date":d.isoformat(),"time":clock,"place":p}
def calculate(data):
    m=person(data["mother"]); c=person(data["child"])
    if date.fromisoformat(m["date"])>=date.fromisoformat(c["date"]): raise ValueError("Patikrink mamos ir vaiko gimimo datas.")
    a=age(c["date"],datetime.now(ZoneInfo("Europe/Vilnius")).date())
    mc,cc=chart(m),chart(c); s=synastry(mc,cc)
    return m,c,a,mc,cc,s
@app.post("/api/preview")
def preview():
    data=request.get_json(); m,c,a,mc,cc,s=calculate(data)
    good=next((x for x in s["aspects"] if x["aspect"] in ("trinas","sekstilis") and x["mother"]!=x["child"]),None)
    hard=next((x for x in s["aspects"] if x["aspect"] in ("kvadratūra","opozicija") and x["mother"]!=x["child"]),None)
    def label(x): return f'Mamos {x["mother"]} – vaiko {x["child"]}: {x["aspect"]} (orbas {x["orb"]:.1f}°)'
    strength=(label(good)+". Simboliškai tai galima tyrinėti kaip sklandesnio bendradarbiavimo temą. Prisimink, kada jūsų abiejų iniciatyvos papildė viena kitą.") if good else "Patikimo harmoningo aspekto šioje peržiūroje nepateikiame. Ryšio stiprybę padeda atrasti realios situacijos, kuriose kartu jaučiatės saugiai."
    difference=(label(hard)+". Astrologinėje simbolikoje tai kviečia pastebėti, ar ta pati situacija jums turi skirtingą reikšmę. Pabandyk paklausti, ko tuo metu vaikui reikia.") if hard else "Nepateikiame nepatikimo konflikto aspekto. Stebėk, kaip jūsų požiūris į savarankiškumą skiriasi kasdienybėje."
    return jsonify(age=a,strength=strength,difference=difference,notes=mc["notes"]+cc["notes"],paid=False)
@app.post("/api/checkout")
def checkout():
    # Fail closed: production sale remains disabled until independent audit.
    return jsonify(error="Prekyba dar neaktyvi. Mokėjimų ir duomenų apsaugos auditas nebaigtas."),503
@app.get("/health")
def health(): return jsonify(status="preview",sales_enabled=False)
from commerce import init_commerce
init_commerce(app, calculate)
if __name__=="__main__": app.run(host="127.0.0.1",port=8080,debug=False)
