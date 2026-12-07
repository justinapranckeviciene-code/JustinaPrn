# MANO VAIKAS IR AŠ | mom_justina

Atskira bandomoji programa. TARO pagrindinės versijos nekeičia. **Prekybai neparengta.**

## Paleisti lokaliai
Python 3.11+, `pip install -r requirements.txt`, `python app.py`, http://127.0.0.1:8080. Testai: `python -m unittest discover -s tests`. Naudoti tik išgalvotus duomenis. Naršyklės kodas siunčia gimimo duomenis tik serveriui; peržiūra jų neišsaugo. Miestų paieška naudoja vietinį LT sąrašą ir Open-Meteo geocoding.

## Įdiegta
- Lietuviška mobili forma, nežinomas laikas, miestų pasirinkimas, klausimynas, amžius, 18 skyrių pristatymas.
- Swiss Ephemeris skaičiavimai, istorinės IANA laiko juostos, Placidus, pagrindiniai aspektai ir būstų persidengimai, nemokama simbolinė įžvalga. Nežinomo laiko atveju konservatyviai praleidžiami greiti kūnai ir visi tikslūs aspektai.
- Mokėjimo endpoint uždarytas ir mokėjimo mygtukas išjungtas. Nėra netikrų mokėjimų.
- Pridėta pilnos ataskaitos struktūra ir generavimo instrukcija.

## Prieš prekybą būtina
1. Patikrinti Swiss Ephemeris komercinio naudojimo licenciją, licencijuotus efemeridžių failus, Chironą ir etaloninius rezultatus, Placidus ribines platumas, aspektų orbus, nežinomų laikų ribas. Dabartinis Moshier fallback / trūkstami failai pranešami. Vidiniai natal aspektai dar turi būti išvalyti nuo savęs ir dublių.
2. Įdiegti patikimą ilgalaikę DB, el. pašto tapatybės patvirtinimą, privačias ataskaitas, savininkės teises, apsaugą nuo užklausų piktnaudžiavimo, duomenų trynimą ir saugojimo politiką, informacinį privatumo tekstą. Nereikia tikrų vaikų duomenų testams.
3. Stripe Checkout EUR 2999, serverio pasirašyto webhook tikrinimas, nekintama pora, idempotentinė ataskaita. Jokios viešos prekybos iki audito.
4. Prijungti AI generavimą pagal content.py, tik faktiniai skaičiavimai ir amžius, pseudonimizuota anketa, struktūrinė validacija, 18 skyrių, 10 dialogų, taisyklių ir laiškas, savikainos matavimas. Dabartinis nemokamas rezultatas – taisyklėmis paremtas, ne pilna AI analizė.
5. Sukurti patvarų PDF (lietuviški šriftai, atmintinė), tik autorizuotą tiesioginį atsisiuntimą / peržiūrą, el. pašto pristatymą, Instagram išorinės naršyklės alternatyvą.
6. Patikrinti amžių 2/4/7/10/12/16/25, du skirtingus vaikus, mokėjimo apsaugą, PDF Android/iPhone/Instagram, el. paštą. Testai pridėti, bet jų vykdymas šiame commit nepatvirtintas.
