// Vercel Serverless Function - odczyt paragonu przez AI (Gemini, DeepSeek)
// Dostep: wlasny klucz Gemini uzytkownika (userKey) LUB zalogowany user z whitelisty (klucze z env).
// DeepSeek dziala tylko na kontach z DEEPSEEK_EMAILS i tylko gdy ustawiono DEEPSEEK_API_KEY w Vercel.
const SUPA_URL = 'https://glclenuamkgzizcfyuus.supabase.co';
const SUPA_ANON = 'sb_publishable_WdzmE1U3h3a_S837L8OePg_Bnogeb3w'; // klucz publiczny (nie sekret)
const MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE = 4 * 1024 * 1024; // base64; apka wysyla zdjecia do 1280 px, czyli duzo mniejsze
export const config = { maxDuration: 60 };

function emailList(v, fallback) {
  return (v || fallback).toLowerCase().split(',').map(function(x) { return x.trim(); }).filter(Boolean);
}

// e-mail zalogowanego uzytkownika albo null. Liczy sie tylko adres potwierdzony przez Google:
// sama rejestracja haslem na cudzy adres nie moze otworzyc whitelisty.
async function userEmail(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  try {
    const u = await fetch(SUPA_URL + '/auth/v1/user', { headers: { apikey: SUPA_ANON, Authorization: auth }, signal: AbortSignal.timeout(8000) });
    if (!u.ok) return null;
    const usr = await u.json();
    const meta = usr.app_metadata || {};
    const providers = meta.providers || [meta.provider];
    if (!usr.email || !usr.email_confirmed_at || providers.indexOf('google') === -1) return null;
    return usr.email.toLowerCase();
  } catch (e) { console.error('auth check failed', String(e)); return null; }
}

// obie funkcje zwracaja {text} albo {status}
async function askGemini(key, prompt, image, mime, models) {
  const payload = JSON.stringify({
    contents: [{ parts: [ { text: prompt }, { inline_data: { mime_type: mime, data: image } } ] }],
    generationConfig: { response_mime_type: 'application/json', temperature: 0.1 }
  });
  let status = 502;
  for (let i = 0; i < models.length; i++) {
    let r;
    try {
      r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, // w naglowku, zeby klucz nie trafial do logow z adresem
        body: payload,
        signal: AbortSignal.timeout(25000)
      });
    } catch (e) { console.error('Gemini (' + models[i] + '):', String(e)); return { status: 504 }; }
    if (r.ok) {
      const d = await r.json();
      const parts = d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts;
      return { text: (parts && parts[0] && parts[0].text) || '{"items":[]}' };
    }
    status = r.status;
    console.error('Gemini error (' + models[i] + ', status ' + status + '):', (await r.text()).slice(0, 300));
    if ([429, 500, 503].indexOf(status) === -1) break;
    if (i < models.length - 1) await new Promise(function(resolve) { setTimeout(resolve, 2000); });
  }
  return { status: status };
}

async function askDeepSeek(key, prompt, image, mime) {
  try {
    const ask = (json) => fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
        thinking: { type: 'disabled' }, // przepisywanie paragonu nie wymaga rozumowania, a trwaloby duzo dluzej
        response_format: json ? { type: 'json_object' } : undefined,
        temperature: 0.1,
        max_tokens: 8000,
        messages: [{ role: 'user', content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + image, detail: 'original' } }
        ] }]
      }),
      signal: AbortSignal.timeout(28000)
    });
    let r = await ask(true);
    // dokumentacja nie mowi wprost, czy tryb JSON dziala ze zdjeciami; bez niego prompt i tak prosi o JSON
    if (r.status === 400) r = await ask(false);
    if (!r.ok) {
      console.error('DeepSeek error (status ' + r.status + '):', (await r.text()).slice(0, 300));
      return { status: r.status };
    }
    const d = await r.json();
    return { text: (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '{"items":[]}' };
  } catch (e) { console.error('DeepSeek:', String(e)); return { status: 504 }; }
}

// liczba dodatnia z odpowiedzi AI; przyjmuje tez zapis "2,5" i "1 234,50"
function num(v) {
  let s = String(v === null || v === undefined ? '' : v).replace(/\s/g, '');
  if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return n > 0 && isFinite(n) ? n : 0;
}
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const { image, mimeType, userKey, engine } = req.body || {};
  if (!image || typeof image !== 'string') {
    return res.status(400).json({ error: 'Brak obrazu' });
  }
  if (image.length > MAX_IMAGE) return res.status(413).json({ error: 'Zdjecie jest za duze' });
  const mime = mimeType || 'image/jpeg';
  if (MIMES.indexOf(mime) === -1) return res.status(400).json({ error: 'Nieobslugiwany format zdjecia' });

  const ownKey = userKey && typeof userKey === 'string' && userKey.trim().length > 20 ? userKey.trim() : null;
  const email = await userEmail(req);
  const allowed = !!email && emailList(process.env.ALLOWED_EMAILS, 'marek.wolny@gmail.com,mareczek85@gmail.com,ela.sermet@gmail.com').indexOf(email) !== -1;
  const geminiKey = ownKey || (allowed ? process.env.GEMINI_API_KEY : null);
  const deepseekKey = !!email && emailList(process.env.DEEPSEEK_EMAILS, 'marek.wolny@gmail.com,mareczek85@gmail.com').indexOf(email) !== -1
    ? process.env.DEEPSEEK_API_KEY : null;

  if (engine === 'deepseek' && !deepseekKey) {
    return res.status(403).json({ error: 'DeepSeek nie jest skonfigurowany dla tego konta (brak DEEPSEEK_API_KEY w Vercel?)' });
  }
  if (!geminiKey && !deepseekKey) {
    return res.status(403).json({ error: 'Analiza AI wymaga wlasnego klucza Gemini', needKey: true });
  }
  const prompt = [
    'Przeanalizuj zdjecie paragonu (rachunku) z restauracji lub sklepu.',
    '',
    'Wyodrebnij pozycje zakupow. Pomin sumy, podatki, rabaty calosciowe, dane kontaktowe.',
    'Dla KAZDEJ pozycji podaj:',
    '- name: nazwa DOKLADNIE tak, jak jest wydrukowana na paragonie (zachowaj oryginalny jezyk i pisownie; popraw tylko oczywiste bledy odczytu OCR, np. brakujaca litere). NIE tlumacz tego pola.',
    '- name_pl: ta sama pozycja przetlumaczona na jezyk polski, krotko i naturalnie (np. "Birra Korca" -> "Piwo Korca", "Tave kosi" -> "Zapiekanka jagnieca z jogurtem"). Jesli nazwa juz jest po polsku, powtorz ja bez zmian.',
    '- qty: ilosc DOKLADNIE jak na paragonie, takze ulamkowa (przy "4x Piwo" qty=4, przy "2,5 x 12,00" qty=2.5, przy "0,350 kg" qty=0.35). NIGDY nie zaokraglaj.',
    '- unit_price: cena jednostkowa wydrukowana na paragonie jako liczba; jesli jej nie ma, null.',
    '- line_total: kwota KONCOWA calej pozycji przepisana z paragonu (zwykle przy prawej krawedzi). NIE licz jej samodzielnie, przepisz wydrukowana. Jesli bezposrednio pod pozycja jest jej wlasny rabat, podaj kwote po rabacie. Jesli kwoty pozycji nie widac, null.',
    '',
    'Podaj tez:',
    '- merchant: nazwa lokalu/sklepu z naglowka paragonu (bez formy prawnej typu Sp. z o.o., sh.p.k., Ltd; bez adresu). Jesli nie widac, pusty string.',
    '- category: jedna z wartosci "jedzenie", "transport", "nocleg", "rozrywka", "zakupy", "inne" - dopasowana do charakteru calego paragonu (restauracja/bar/kawiarnia = jedzenie, taxi/paliwo/bilety = transport, hotel/apartament = nocleg, atrakcje/kluby/wycieczki = rozrywka, sklep/pamiatki = zakupy).',
    '- currency: 3-literowy kod ISO waluty widocznej na paragonie (np. PLN, EUR, ALL, HRK). Jesli nie da sie ustalic, pusty string.',
    '',
    'Zwroc czysty JSON, bez komentarzy:',
    '{"merchant":"...","category":"jedzenie","currency":"ALL","items":[{"name":"Birra Korca","name_pl":"Piwo Korca","qty":2.5,"unit_price":250,"line_total":625}]}',
    'Jesli to nie jest paragon, zwroc {"merchant":"","category":"inne","currency":"","items":[]}.'
  ].join('\n');
  try {
    let used = 'gemini';
    let out = { status: 502 };
    if (engine !== 'deepseek' && geminiKey) {
      // gdy jest zapas w postaci DeepSeeka, nie czekamy na wszystkie powtorki
      const models = deepseekKey && engine !== 'gemini'
        ? ['gemini-2.5-flash', 'gemini-2.5-flash-lite']
        : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];
      out = await askGemini(geminiKey, prompt, image, mime, models);
    }
    if (!out.text && deepseekKey && engine !== 'gemini') {
      used = 'deepseek';
      out = await askDeepSeek(deepseekKey, prompt, image, mime);
    }
    if (!out.text) {
      const name = used === 'deepseek' ? 'DeepSeek' : 'Gemini';
      if (used === 'gemini' && [400, 401, 403].indexOf(out.status) !== -1) {
        return res.status(403).json({ error: 'Klucz Gemini nieprawidlowy lub bez uprawnien - sprawdz klucz', needKey: !!ownKey });
      }
      if (out.status === 402) return res.status(502).json({ error: 'Brak srodkow na koncie DeepSeek' });
      if (out.status === 401) return res.status(502).json({ error: 'Klucz DeepSeek jest nieprawidlowy' });
      return res.status(502).json({ error: name + ' nie odpowiada - sprobuj ponownie za minute' });
    }
    const text = out.text;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      const m = text.match(/\{[\s\S]*\}/);
      parsed = m ? JSON.parse(m[0]) : { items: [] };
    }
    const items = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, 200).map(function(it) {
      const orig = String(it.name || '').slice(0, 120).trim();
      const pl = String(it.name_pl || '').slice(0, 120).trim();
      let qty = num(it.qty) || 1;
      let shown = pl || orig;
      // Wiazaca jest kwota wydrukowana przy pozycji, a nie iloczyn ilosc x cena:
      // cena jednostkowa jest z niej wyliczana, wiec qty * unit_price zawsze ja odtwarza.
      const total = num(it.line_total) || qty * num(it.unit_price);
      // baza nie przyjmuje ilosci ponizej 1 (greatest(1, ...)), wiec np. 0,35 kg
      // zapisujemy jako 1 x kwota pozycji, a wage dopisujemy do nazwy
      if (qty < 1) {
        shown += ' (' + String(qty).replace('.', ',') + ')';
        qty = 1;
      }
      return { name: orig, name_pl: shown, qty: qty, unit_price: total / qty };
    }).filter(function(it) { return it.name; });
    const CATS = ['jedzenie', 'transport', 'nocleg', 'rozrywka', 'zakupy', 'inne'];
    const cat = String(parsed.category || '').toLowerCase().trim();
    const code = String(parsed.currency || '').toUpperCase().trim();
    return res.status(200).json({
      engine: used,
      items: items,
      merchant: String(parsed.merchant || '').slice(0, 60).trim(),
      category: CATS.indexOf(cat) !== -1 ? cat : null,
      currency: /^[A-Z]{3}$/.test(code) ? code : null
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Blad serwera' });
  }
}
