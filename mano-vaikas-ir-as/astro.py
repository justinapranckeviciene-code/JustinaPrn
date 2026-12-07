"""Tropical geocentric positions. Swiss Ephemeris licensing and data must be verified before sale."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
import swisseph as swe
import os

PLANETS = {"Saulė":swe.SUN,"Mėnulis":swe.MOON,"Merkurijus":swe.MERCURY,"Venera":swe.VENUS,"Marsas":swe.MARS,"Jupiteris":swe.JUPITER,"Saturnas":swe.SATURN,"Uranas":swe.URANUS,"Neptūnas":swe.NEPTUNE,"Plutonas":swe.PLUTO,"Chironas":swe.CHIRON,"Šiaurinis mazgas":swe.TRUE_NODE}
SIGNS = ["Avinas","Jautis","Dvyniai","Vėžys","Liūtas","Mergelė","Svarstyklės","Skorpionas","Šaulys","Ožiaragis","Vandenis","Žuvys"]
ASPECTS = [(0,"jungtis",8),(60,"sekstilis",4),(90,"kvadratūra",6),(120,"trinas",6),(180,"opozicija",8)]
swe.set_ephe_path(os.getenv("EPHEMERIS_PATH","./ephe"))
def age(birth, today):
    b=date.fromisoformat(birth) if isinstance(birth,str) else birth
    if b>today: raise ValueError("Gimimo data negali būti ateityje.")
    y=today.year-b.year-((today.month,today.day)<(b.month,b.day))
    m=(today.year-b.year)*12+today.month-b.month-(today.day<b.day)
    return {"years":y,"months":max(0,m)}
def utc_local(day, clock, tz):
    n=datetime.combine(day,clock)
    z=ZoneInfo(tz)
    candidates=set()
    for fold in (0,1):
        a=n.replace(tzinfo=z,fold=fold)
        u=a.astimezone(timezone.utc)
        if u.astimezone(z).replace(tzinfo=None)==n: candidates.add(u)
    if len(candidates)!=1: raise ValueError("Gimimo laikas sutampa su laiko juostos perėjimu. Pažymėk laiką nežinomu arba patikslink.")
    return candidates.pop()
def jd(u):
    return swe.julday(u.year,u.month,u.day,u.hour+u.minute/60+u.second/3600)
def planet(j, p):
    pos,flags=swe.calc_ut(j,p,swe.FLG_SWIEPH|swe.FLG_SPEED)
    return pos[0]%360, flags
def sign(x): return SIGNS[int(x//30)]
def chart(person):
    d=date.fromisoformat(person["date"])
    p=person["place"]; tz=p["timezone"]; lat=float(p["latitude"]); lon=float(p["longitude"])
    known=bool(person.get("time"))
    notes=[]; planets={}; flags_used=set()
    if known:
        j=jd(utc_local(d,time.fromisoformat(person["time"]),tz))
        for name,code in PLANETS.items():
            try:
                x,fl=planet(j,code); flags_used.add(fl & (swe.FLG_SWIEPH|swe.FLG_MOSEPH|swe.FLG_JPLEPH))
                planets[name]={"longitude":round(x,6),"sign":sign(x)}
            except swe.Error: notes.append(name+": efemeridžių duomenys neprieinami.")
        houses=None
        try:
            cusps,ascmc=swe.houses_ex(j,lat,lon,b'P')
            houses={"cusps":list(cusps),"ascendant":ascmc[0]%360,"mc":ascmc[1]%360}
        except swe.Error: notes.append("Placidus būstai šiai vietai neapskaičiuojami.")
    else:
        houses=None
        notes.append("Gimimo laikas nežinomas: nepateikiami būstai, ASC, tikslūs laipsniai ar aspektai.")
        # Deliberately omit fast bodies and any sampled sign changes. No exact noon claim.
        z=ZoneInfo(tz)
        start=datetime.combine(d,time.min).replace(tzinfo=z).astimezone(timezone.utc)
        end=datetime.combine(d+timedelta(days=1),time.min).replace(tzinfo=z).astimezone(timezone.utc)
        for name,code in PLANETS.items():
            if name in ("Mėnulis","Merkurijus","Venera","Saulė","Marsas"): continue
            try:
                xs=[planet(jd(start+(end-start)*i/24),code)[0] for i in range(25)]
                # Conservative margin around sign boundaries.
                if len({sign(x) for x in xs})==1 and min(min(x%30,30-x%30) for x in xs)>.25:
                    planets[name]={"sign":sign(xs[0])}
            except swe.Error: notes.append(name+": efemeridžių duomenys neprieinami.")
    if "Šiaurinis mazgas" in planets:
        n=planets["Šiaurinis mazgas"]
        x=n.get("longitude")
        planets["Pietinis mazgas"]={"sign":SIGNS[(SIGNS.index(n["sign"])+6)%12],**({"longitude":(x+180)%360} if x is not None else {})}
    if swe.FLG_MOSEPH in flags_used: notes.append("Naudota Moshier atsarginė efemeridė; prieš prekybą patikrinti etaloninius skaičiavimus.")
    return {"planets":planets,"houses":houses,"notes":notes,"known_time":known}
def house_of(x,cusps):
    for i,c in enumerate(cusps):
        if (x-c)%360 < (cusps[(i+1)%12]-c)%360: return i+1
def aspects(a,b):
    out=[]
    for an,av in a["planets"].items():
        for bn,bv in b["planets"].items():
            if "longitude" not in av or "longitude" not in bv: continue
            delta=abs((av["longitude"]-bv["longitude"]+180)%360-180)
            for target,label,orb in ASPECTS:
                if abs(delta-target)<=orb:
                    out.append({"mother":an,"child":bn,"aspect":label,"orb":round(abs(delta-target),3)})
    return sorted(out,key=lambda x:x["orb"])
def synastry(a,b):
    overlays={}
    for label,source,target in [("mother_in_child",a,b),("child_in_mother",b,a)]:
        overlays[label]={n:house_of(v["longitude"],target["houses"]["cusps"]) for n,v in source["planets"].items() if "longitude" in v and target["houses"]} 
    return {"aspects":aspects(a,b),"mother_natal":aspects(a,a),"child_natal":aspects(b,b),"overlays":overlays}
