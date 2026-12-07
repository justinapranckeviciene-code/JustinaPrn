# Bandomoji mokamos dalies integracija

**Neleisti tikriems klientams.** Ši integracija leidžia tik Stripe testinius raktus ir tik savininkės sesiją. Viešas pirkimo mygtukas lieka išjungtas. Nei tikrų mokėjimų, nei mokamų AI užklausų neatlikta. Testinei versijai:
- `SESSION_SECRET`, `COOKIE_SECURE=1`, `STAGING_OWNER_KEY` (>=32 simboliai), `STAGING_PUBLIC_ORIGIN`, `STAGING_DB` (privačiame patvariame diske).
- `STAGING_CHECKOUT=1`, `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_WEBHOOK_SECRET`; Stripe test webhook į `/api/staging/webhook`.
- Savininkės prisijungimas POST /api/staging/login, JSON key; Checkout POST /api/staging/checkout su ta pačia forma ir synthetic_data_confirmed=true. Jokio viešo savininkės rakto.
- Apmokėjimą patvirtina tik pasirašytas testinis webhook, suma EUR 2999, sesijos ir užsakymo identifikatorius. Po apmokėjimo savininkė gali POST /api/staging/order/{id}/generate, jei ALLOW_STAGING_AI=1, OPENAI_API_KEY ir OPENAI_MODEL sukonfigūruoti. Pagal nutylėjimą AI išjungtas. Naudoti išgalvotus duomenis.
- Ataskaita GET /api/staging/order/{id}/report; PDF GET /api/staging/order/{id}/pdf, ?view=1 peržiūra, ?memo=1 taisyklių atmintinė. PDF_FONT_PATH – Unicode šriftas.
- AI išlaidos apskaičiuojamos tik pateikus aktualius AI_INPUT_USD_PER_M ir AI_OUTPUT_USD_PER_M. Nepatvirtinta tikroji savikaina.
- Vienam užsakymui vienas generavimo bandymas, mokamą rezultatą atidarant iš naujo generavimas nevykdomas. Generavimo klaida užfiksuojama, automatiškai nekartojama.
- Savininkė gali DELETE /api/staging/order/{id}. Realiems klientams būtinas patvirtintas el. paštas, privačios paskyros ir atkūrimas, produkcinė DB, išsaugojimo/trynimo automatika, rate limiting, CSRF, saugus pranešimų ir PDF pristatymas el. paštu, duomenų teisinis auditas. Atmintinės 1 puslapio apribojimas ir telefonų testavimas dar nepatvirtinti. PDF šiuo metu generuojamas iš išsaugoto rezultato, ne AI pakartojimas.
