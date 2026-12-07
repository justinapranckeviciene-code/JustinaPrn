from babel import Locale
import unicodedata
def normalized(s):
    return "".join(c for c in unicodedata.normalize("NFKD",str(s).casefold().strip()) if not unicodedata.combining(c))
LT=Locale.parse("lt").territories
COUNTRIES={}
for lang in ("lt","en"):
    for code,name in Locale.parse(lang).territories.items():
        if len(code)==2 and code.isalpha():
            COUNTRIES[normalized(name)]=code
            COUNTRIES[code.lower()]=code
COUNTRIES.update({"anglija":"GB","didzioji britanija":"GB","jungtine karalyste":"GB","uk":"GB","amerika":"US","jav":"US","rusija":"RU"})
def country_code(s):
    code=COUNTRIES.get(normalized(s))
    if not code: raise ValueError("Įrašyk šalies pavadinimą, pvz. Lietuva, Lenkija, Vokietija.")
    return code
def country_name(code): return LT.get(code,code)
