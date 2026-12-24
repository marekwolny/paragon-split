import * as api from './data.js';
import { db, SUPABASE_URL } from './data.js';
import { changeShares, tapShares, isEven, byPieces, sumShares, splitCents } from './split.js';

// ---------- stan ----------
let chan = null; // kanal do rozglaszania zmian innym urzadzeniom
let sessionId = null;
let session = null;
let people = [];
let items = [];
let assignments = []; // {item_id, person_id, shares}
let payments = []; // {session_id, person_id, amount}
let curId = null;  // osoba wybrana nad lista pozycji
let editId = null; // pozycja z otwarta edycja
let openId = null; // pozycja z otwarta zmiana sztuk
let lastPhoto = null; // {base64, stored} - ostatnie zdjecie do ponownej analizy bez wybierania pliku

const $ = (id) => document.getElementById(id);
const fmt = (n) => (Math.round(n * 100) / 100).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function toast(msg, ms = 2500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- start ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// przycisk instalacji PWA
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  const b = $('btn-install');
  if (b) b.classList.remove('hidden');
});
function bindInstall() {
  const b = $('btn-install');
  if (!b) return;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (isIos && !standalone) b.classList.remove('hidden');
  b.onclick = async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
      b.classList.add('hidden');
    } else if (isIos) {
      toast('Safari: Udostępnij → „Dodaj do ekranu początkowego"', 5000);
    } else {
      toast('Menu przeglądarki → „Zainstaluj aplikację"', 4000);
    }
  };
}

init();

async function init() {
  bindInstall();
  const params = new URLSearchParams(location.search);
  sessionId = params.get('s');

  if (!sessionId) {
    $('view-landing').classList.remove('hidden');
    $('btn-new').onclick = () => createSession(); // bez argumentu! (event to nie groupId)
    initLanding();
    return;
  }

  $('view-session').classList.remove('hidden');
  $('btn-share').classList.remove('hidden');
  bindUI();
  await loadAll();
  subscribeRealtime();
}

async function createSession(groupId) {
  try {
    const s = await api.createSession({ groupId: groupId || null });
    if (!groupId) saveMyBills([{ id: s.id, name: s.name, created_at: s.created_at || new Date().toISOString() }, ...myBills()]);
    location.search = '?s=' + s.id;
  } catch (e) { toast('Błąd: ' + e.message); }
}

// zapis poszedl: powiadom innych i przeladuj u siebie
function synced() {
  api.announce(chan);
  loadAll();
}

// ---------- landing: logowanie + grupy ----------
async function initLanding() {
  $('btn-login').onclick = async () => {
    const { error } = await db.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin } });
    if (error) toast('Błąd logowania: ' + error.message);
  };
  $('btn-logout').onclick = async () => { await db.auth.signOut(); renderAuth(null); };
  $('btn-new-group').onclick = createGroup;
  $('group-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') createGroup(); });

  const { data: { user } } = await db.auth.getUser();
  renderAuth(user);
  db.auth.onAuthStateChange((_ev, sess) => renderAuth(sess ? sess.user : null));
}

let currentUser = null;
async function renderAuth(user) {
  currentUser = user;
  $('auth-logged-out').classList.toggle('hidden', !!user);
  $('auth-logged-in').classList.toggle('hidden', !user);
  if (user) $('auth-email').textContent = '👤 ' + (user.email || 'zalogowano');
  if (user) showAdminLink();
  renderGroupsList();
  renderMyBills();
}

// ---------- landing: wlasne rachunki spoza grup ----------
// Lista z urzadzenia (dziala bez logowania) + z konta (na kazdym urzadzeniu po zalogowaniu).
function myBills() {
  try {
    const v = JSON.parse(localStorage.getItem('myBills') || '[]');
    return Array.isArray(v) ? v.filter(b => b && b.id) : []; // skasowane znikaja przy probie otwarcia
  } catch { return []; }
}
function saveMyBills(list) {
  try { localStorage.setItem('myBills', JSON.stringify(list.slice(0, 50))); } catch { /* tryb prywatny */ }
}

let billsSeq = 0;
async function renderMyBills() {
  const box = $('my-bills-list');
  if (!box) return;
  const seq = ++billsSeq;
  const remote = currentUser ? await api.mySessions().catch(() => []) : [];
  if (seq !== billsSeq) return;
  const seen = new Set(remote.map(b => b.id));
  const all = [...remote, ...myBills().filter(b => !seen.has(b.id))]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  box.innerHTML = all.length ? '' : '<p class="muted small">' + t('Brak rachunków — utwórz pierwszy powyżej. Starszy rachunek pojawi się tu, gdy otworzysz jego link.') + '</p>';
  for (const b of all) {
    const a = document.createElement('a');
    a.className = 'group-link';
    a.href = 'index.html?s=' + b.id;
    a.textContent = '🧾 ' + (b.name || 'Rachunek') + ' · ' + new Date(b.created_at).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
      + (b.visited ? t(' (otwarty z linku)') : '');
    box.appendChild(a);
  }
}

// link do panelu widoczny tylko dla kont z tabeli `admins` — o tym, kto nim jest,
// decyduje baza (funkcja is_admin), nie przegladarka
let adminLinkShown = false;
async function showAdminLink() {
  if (adminLinkShown) return;
  const { data, error } = await db.rpc('is_admin');
  if (error || !data) return;
  adminLinkShown = true;
  const btns = document.querySelector('.header-btns');
  if (!btns) return;
  const a = document.createElement('a');
  a.className = 'btn-small';
  a.href = 'admin.html';
  a.textContent = '🛠️';
  a.title = 'Panel administracyjny';
  btns.prepend(a);
}

function visitedGroups() {
  try { return JSON.parse(localStorage.getItem('visitedGroups') || '[]'); } catch { return []; }
}

let groupsSeq = 0;
async function renderGroupsList() {
  const box = $('groups-list');

  // lista grup widoczna tylko po zalogowaniu
  if (!currentUser) {
    box.innerHTML = '<p class="muted small">Zaloguj się, aby zobaczyć swoje grupy. Do cudzej grupy dołączysz przez otrzymany link.</p>';
    return;
  }

  // renderAuth() wola sie dwa razy (getUser + onAuthStateChange), wiec bez tego licznika
  // oba przebiegi dopisywaly sie do listy i grupy dublowaly sie na ekranie
  const seq = ++groupsSeq;
  const mine = await api.myGroups(currentUser.id).catch(() => []);
  if (seq !== groupsSeq) return;
  box.innerHTML = '';
  const seen = new Set(mine.map(g => g.id));
  const visited = visitedGroups().filter(g => !seen.has(g.id));
  const all = [...mine, ...visited.map(v => ({ ...v, visited: true }))];
  if (!all.length) {
    box.innerHTML = '<p class="muted small">Brak grup — utwórz pierwszą poniżej.</p>';
    return;
  }
  for (const g of all) {
    const a = document.createElement('a');
    a.className = 'group-link';
    a.href = 'group.html?g=' + g.id;
    a.textContent = '🏕️ ' + g.name + (g.visited ? ' (dołączono z linku)' : '');
    box.appendChild(a);
  }
}

async function createGroup() {
  if (!currentUser) return toast('Zaloguj się, aby utworzyć grupę');
  const name = $('group-name').value.trim() || 'Wyjazd';
  try {
    const g = await api.createGroup(name, currentUser.id);
    location.href = 'group.html?g=' + g.id;
  } catch (e) { toast('Błąd: ' + e.message); }
}

// ---------- dane ----------
async function loadAll() {
  let b;
  try { b = await api.loadSessionBundle(sessionId); }
  catch (e) {
    // skasowany rachunek znika z listy na urzadzeniu; blad sieci jej nie rusza
    if (e.message === 'Nie znaleziono sesji') saveMyBills(myBills().filter(x => x.id !== sessionId));
    toast('Nie znaleziono sesji');
    return;
  }
  // w kolejce sa jeszcze nasze zapisy: ten odczyt jest starszy niz ekran, nowy pojdzie po oproznieniu kolejki
  if (pending) return;
  session = b.session;
  people = b.people;
  items = b.items;
  assignments = b.assignments;
  payments = b.payments;

  // nazwa na liscie „Twoje rachunki" ma nadazac za zmianami (AI wpisuje nazwe lokalu)
  const mineBills = myBills();
  const known = mineBills.find(x => x.id === sessionId);
  if (known && known.name !== session.name) { known.name = session.name; saveMyBills(mineBills); }
  // rachunek otwarty z linku tez zapamietujemy — inaczej do starszych nie da sie wrocic
  if (!known && !session.group_id) {
    saveMyBills([{ id: sessionId, name: session.name, created_at: session.created_at, visited: true }, ...mineBills]);
  }

  const back = $('group-backlink');
  if (back && session.group_id) {
    back.classList.remove('hidden');
    $('group-back-a').href = 'group.html?g=' + session.group_id;
  }
  render();
}

// waluta sesji + efektywny kurs PLN
function cur() { return (session && session.currency) || 'PLN'; }
function effectiveRate() {
  if (cur() === 'PLN') return 1;
  // "zaplacono lacznie w PLN" dotyczy calego rachunku, wiec napiwek tez wchodzi do mianownika
  const billTotal = items.reduce((s, it) => s + it.qty * it.unit_price, 0) + (Number(session.tip) || 0);
  const pb = Number(session.paid_base) || 0;
  if (pb > 0 && billTotal > 0) return pb / billTotal;
  return Number(session.fx_rate) || null;
}

// osoby, ktore wylozyly pieniadze na napiwek (moze byc kilka - dzielone rowno)
function tipPayerIds() {
  const raw = session && session.tip_payers;
  const arr = Array.isArray(raw) ? raw : [];
  return arr.filter(id => people.some(p => p.id === id));
}

// ile kazda osoba faktycznie wylozyla: wplaty + jej czesc napiwku
function paidByPerson() {
  const paid = {};
  const hasRow = new Set();
  for (const p of people) paid[p.id] = 0;
  for (const pay of payments) {
    if (paid[pay.person_id] === undefined) continue;
    paid[pay.person_id] += Number(pay.amount) || 0;
    hasRow.add(pay.person_id);
  }
  // Wpisana wplata to CALA gotowka, ktora ktos wylozyl — razem z napiwkiem.
  // Dlatego napiwek doliczamy osobno tylko tym, ktorzy nie maja wpisanej wplaty;
  // inaczej osobie, ktora zaplacila caly rachunek, napiwek liczylby sie dwa razy.
  const tp = tipPayerIds();
  const tip = Number(session.tip) || 0;
  if (tp.length && tip > 0) for (const id of tp) if (!hasRow.has(id)) paid[id] += tip / tp.length;
  return paid;
}
const fmtC = (n) => fmt(n) + ' ' + (cur() === 'PLN' ? 'zł' : cur());

async function fetchNbpRate(code) {
  // tabela A (popularne) -> tabela B (egzotyczne, np. ALL - lek albanski)
  for (const table of ['a', 'b']) {
    try {
      const r = await fetch('https://api.nbp.pl/api/exchangerates/rates/' + table + '/' + code.toLowerCase() + '/?format=json');
      if (r.ok) {
        const d = await r.json();
        if (d.rates && d.rates[0]) return d.rates[0].mid;
      }
    } catch { /* dalej */ }
  }
  return null;
}

// dopisz walute do selecta, jesli jej nie ma
function ensureCurrencyOption(sel, code) {
  if (![...sel.options].some(o => o.value === code)) {
    const o = document.createElement('option');
    o.value = o.textContent = code;
    const other = sel.querySelector('option[value="__other"]');
    if (other) sel.insertBefore(o, other); else sel.appendChild(o);
  }
}

function subscribeRealtime() {
  const reload = debounce(loadAll, 300);
  // w sesji grupowej osoby wisza pod group_id, nie pod session_id
  const peopleFilter = session && session.group_id
    ? `group_id=eq.${session.group_id}`
    : `session_id=eq.${sessionId}`;
  chan = api.subscribe('session-' + sessionId, [
    { table: 'items', filter: `session_id=eq.${sessionId}` },
    { table: 'people', filter: peopleFilter },
    { table: 'assignments', filter: `session_id=eq.${sessionId}` },
    { table: 'sessions', filter: `id=eq.${sessionId}` },
    { table: 'payments', filter: `session_id=eq.${sessionId}` },
  ], reload);
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ---------- UI ----------
function bindUI() {
  $('btn-share').onclick = share;
  $('btn-add-person').onclick = addPerson;
  $('person-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') addPerson(); });
  $('btn-add-item').onclick = addItemManual;
  $('btn-all-assign').onclick = assignRest;
  bindSplitUI();
  $('file-input').addEventListener('change', onPhoto);
  $('session-name').addEventListener('input', debounce(async (e) => {
    const name = e.target.value.trim() || 'Rachunek';
    try { await api.updateSession(sessionId, { name }); api.announce(chan); }
    catch (err) { toast('Błąd: ' + err.message); }
  }, 600));
  const retryBtn = $('btn-retry-ai');
  if (retryBtn) retryBtn.onclick = analyzePhoto;
  $('category').addEventListener('change', async (e) => {
    await api.updateSession(sessionId, { category: e.target.value }).catch(err => toast('Błąd: ' + err.message));
    api.announce(chan);
  });
  $('tip-prop').onclick = () => setTipMode('proportional');
  $('tip-equal').onclick = () => setTipMode('equal');
  $('btn-expand-all').onclick = toggleAllDetails;
  $('btn-copy-summary').onclick = copySummary;

  // link do ustawienia wlasnego klucza AI
  const aiBtn = document.createElement('button');
  aiBtn.className = 'btn-split';
  aiBtn.textContent = '🔑 Własny klucz AI';
  aiBtn.title = 'Ustaw własny klucz Gemini do analizy paragonów';
  aiBtn.onclick = setupAiKey;
  $('receipt-thumbs').insertAdjacentElement('afterend', aiBtn);
  addEngineSelect(aiBtn);

  $('currency').addEventListener('change', async (e) => {
    let c = e.target.value;
    if (c === '__other') {
      const code = (prompt('Podaj 3-literowy kod waluty (ISO), np. ALL dla albańskiego leka, RSD dla dinara serbskiego:') || '').trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) { renderCurrency(); return; }
      ensureCurrencyOption(e.target, code);
      c = code;
      e.target.value = code;
    }
    let patch = { currency: c };
    if (c !== 'PLN') {
      const mid = await fetchNbpRate(c);
      if (mid) patch.fx_rate = mid;
    } else {
      patch.fx_rate = null;
      patch.paid_base = null;
    }
    await api.updateSession(sessionId, patch).catch(err => toast('Błąd: ' + err.message));
    synced();
  });
  $('fx-rate').addEventListener('change', async (e) => {
    const v = Number(e.target.value) || null;
    await api.updateSession(sessionId, { fx_rate: v }).catch(err => toast('Błąd: ' + err.message));
    synced();
  });
  $('paid-base').addEventListener('change', async (e) => {
    const v = Number(e.target.value) || null;
    await api.updateSession(sessionId, { paid_base: v }).catch(err => toast('Błąd: ' + err.message));
    synced();
  });
}

function renderCurrency() {
  const c = cur();
  ensureCurrencyOption($('currency'), c);
  if (document.activeElement !== $('currency')) $('currency').value = c;
  if (document.activeElement !== $('category')) $('category').value = session.category || 'inne';
  const foreign = c !== 'PLN';
  $('fx-rate').classList.toggle('hidden', !foreign);
  $('fx-label').classList.toggle('hidden', !foreign);
  $('paid-base-row').classList.toggle('hidden', !foreign);
  if (foreign) {
    if (document.activeElement !== $('fx-rate')) $('fx-rate').value = session.fx_rate || '';
    if (document.activeElement !== $('paid-base')) $('paid-base').value = session.paid_base || '';
    const eff = effectiveRate();
    $('fx-label').textContent = 'PLN za 1 ' + c + (Number(session.paid_base) > 0 && eff ? ` (kurs z wpłaty: ${eff.toFixed(4)})` : '');
  }
}

function toggleAllDetails() {
  const all = document.querySelectorAll('#summary .person-details');
  if (!all.length) return;
  const anyHidden = [...all].some(d => d.classList.contains('hidden'));
  all.forEach(d => d.classList.toggle('hidden', !anyHidden));
  document.querySelectorAll('#summary .summary-row.clickable').forEach(r => r.classList.toggle('open', anyHidden));
  $('btn-expand-all').textContent = anyHidden ? '▴ Zwiń wszystkich' : '▾ Rozwiń wszystkich';
}

// pelny tekst rozliczenia do wklejenia na czacie
function buildSummaryText() {
  const tot = computeTotals();
  const lines = [t('🧾 Rozliczenie rachunku'), ''];
  const rate = effectiveRate();
  for (const p of people) {
    const plnTxt = cur() !== 'PLN' && rate ? ` (≈ ${fmt(tot.owed[p.id] * rate)} zł)` : '';
    lines.push(`${p.name} ${t('— do zapłaty')} ${fmtC(tot.owed[p.id])}${plnTxt}`);
    for (const item of items) {
      const as = assignments.filter(a => a.item_id === item.id);
      const mine = as.find(a => a.person_id === p.id);
      if (!mine) continue;
      const totalSh = as.reduce((s, a) => s + (a.shares || 1), 0);
      const cost = item.qty * item.unit_price * (mine.shares || 1) / totalSh;
      const shareTxt = totalSh > 1 ? ` (${mine.shares || 1}/${totalSh})` : '';
      lines.push(`  • ${item.name}${shareTxt}: ${fmtC(cost)}`);
    }
    if (tot.tipShares[p.id] > 0.005) lines.push(`  • ${t('napiwek')}: ${fmtC(tot.tipShares[p.id])}`);
    lines.push('');
  }
  lines.push(`${t('Razem')}: ${fmtC(tot.grand)}${cur() !== 'PLN' && rate ? ` ≈ ${fmt(tot.grand * rate)} zł (${rate.toFixed(4)})` : ''}`);
  const tpIds = tipPayerIds();
  if (tpIds.length && tot.tip > 0) {
    const names = tpIds.map(id => (people.find(p => p.id === id) || {}).name).filter(Boolean).join(', ');
    lines.push(`${t('Napiwek wyłożyli')}: ${names} (${fmtC(tot.tip)})`);
  }
  if (tot.unassignedSum > 0.005) lines.push(`⚠️ ${t('Nieprzypisane pozycje')}: ${fmtC(tot.unassignedSum)}`);

  if (payments.length || tipPayerIds().length) {
    const paid = paidByPerson();
    const nets = people.map(p => ({ name: p.name, net: Math.round((paid[p.id] - tot.owed[p.id]) * 100) / 100 }));
    const debtors = nets.filter(x => x.net < -0.005).map(x => ({ ...x, net: -x.net })).sort((a, b) => b.net - a.net);
    const creditors = nets.filter(x => x.net > 0.005).sort((a, b) => b.net - a.net);
    if (debtors.length && creditors.length) {
      lines.push('', t('Kto komu oddaje:'));
      let di = 0, ci = 0;
      while (di < debtors.length && ci < creditors.length) {
        const amount = Math.min(debtors[di].net, creditors[ci].net);
        if (amount > 0.005) lines.push(`  ${debtors[di].name} → ${creditors[ci].name}: ${fmtC(amount)}`);
        debtors[di].net -= amount;
        creditors[ci].net -= amount;
        if (debtors[di].net <= 0.005) di++;
        if (creditors[ci].net <= 0.005) ci++;
      }
    }
  }
  return lines.join('\n');
}

async function copySummary() {
  if (!people.length || !items.length) return toast('Brak danych do rozliczenia');
  try {
    await navigator.clipboard.writeText(buildSummaryText());
    toast('Rozliczenie skopiowane 📋 — wklej na czacie');
  } catch {
    toast('Nie udało się skopiować');
  }
}

async function setTipMode(mode) {
  await api.updateSession(sessionId, { tip_mode: mode }).catch(e => toast('Błąd: ' + e.message));
  synced();
}

async function share() {
  const url = location.href;
  if (navigator.share) {
    try { await navigator.share({ title: 'Podziel rachunek', url }); return; } catch { /* anulowano */ }
  }
  await navigator.clipboard.writeText(url);
  toast('Link skopiowany 📋');
}

// ---------- osoby ----------
async function addPerson() {
  const name = $('person-name').value.trim();
  if (!name) return;
  if (people.some(p => p.name.toLowerCase() === name.toLowerCase())) return toast('Ta osoba już jest');
  $('person-name').value = '';
  try {
    await api.addPerson(session && session.group_id
      ? { groupId: session.group_id, name }
      : { sessionId, name });
    synced();
  } catch (e) { toast('Błąd: ' + e.message); }
}

async function removePerson(id) {
  const p = people.find(x => x.id === id);
  const who = p ? ` „${p.name}"` : '';
  const msg = session && session.group_id
    ? `Usunąć osobę${who} z CAŁEJ grupy? Zniknie ze wszystkich paragonów wyjazdu razem z przypisaniami.`
    : `Usunąć osobę${who} i jej przypisania?`;
  if (!confirm(msg)) return;
  try { await api.deletePerson(id); synced(); }
  catch (e) { toast('Błąd: ' + e.message); }
}

// ---------- pozycje ----------
let tmpSeq = 0;
function addItemManual() {
  const id = 'tmp' + (++tmpSeq);
  editId = id;
  openId = null;
  const row = { name: t('Nowa pozycja'), qty: 1, unit_price: 0, position: items.length };
  perform(t('Dodano pozycję'), [{ k: 'x', id, row, as: [], from: false, to: true }]);
}

function removeItem(id) {
  const item = itemById(id);
  if (!item) return;
  editId = openId = null;
  perform(t('Usunięto') + ': ' + item.name, [{ k: 'x', id, from: true, to: false }]);
}

// ---------- zmiany z mozliwoscia cofniecia ----------
// Kazda zmiana to lista operacji {k, ..., from, to}: najpierw na ekranie, potem do bazy, po kolei.
// Cofniecie rusza tylko to, co nadal ma wartosc ustawiona przez nas — cudzych zmian nie nadpisuje.
//   a: udzial osoby w pozycji   f: pole pozycji   x: istnienie pozycji
//   t: napiwek                  y: kto wylozyl napiwek   w: wplata osoby (null = brak)
let history = [], redoStack = [];
let chain = Promise.resolve();
let pending = 0;
const alias = {}; // przywrocona pozycja dostaje w bazie nowe id: stare -> nowe
const rid = (id) => { while (alias[id]) id = alias[id]; return id; };
const itemById = (id) => items.find(x => x.id === rid(id));

function enqueue(fn) {
  pending++;
  chain = chain.then(fn)
    .catch(e => toast(t('Błąd: ') + e.message))
    .then(() => { if (--pending === 0) synced(); });
}

function sharesOf(itemId) {
  const s = {};
  for (const a of assignments) if (a.item_id === rid(itemId) && people.some(p => p.id === a.person_id)) s[a.person_id] = a.shares || 1;
  return s;
}

function readOp(o) {
  if (o.k === 'a') return itemById(o.id) ? sharesOf(o.id)[o.p] || 0 : undefined;
  if (o.k === 'f') return (itemById(o.id) || {})[o.f];
  if (o.k === 'x') return !!itemById(o.id);
  if (o.k === 't') return Number(session.tip) || 0;
  if (o.k === 'y') return tipPayerIds().join();
  const pay = payments.find(x => x.person_id === o.p);
  return pay ? Number(pay.amount) || 0 : null;
}
function same(a, b) {
  if (typeof a === 'number' && b !== null && b !== undefined) return Math.abs(a - Number(b)) < 0.005;
  return String(a) === String(b);
}

function writeOp(o, v) {
  if (o.k === 'a') {
    const iid = rid(o.id);
    assignments = assignments.filter(a => !(a.item_id === iid && a.person_id === o.p));
    if (v) assignments.push({ item_id: iid, person_id: o.p, session_id: sessionId, shares: v });
    enqueue(() => api.setAssignment(sessionId, rid(o.id), o.p, v));
  } else if (o.k === 'f') {
    itemById(o.id)[o.f] = v;
    enqueue(() => api.updateItem(rid(o.id), { [o.f]: v }));
  } else if (o.k === 't') {
    session.tip = v;
    enqueue(() => api.updateSession(sessionId, { tip: v }));
  } else if (o.k === 'y') {
    const ids = v ? v.split(',') : [];
    session.tip_payers = ids;
    enqueue(() => api.updateSession(sessionId, { tip_payers: ids }));
  } else if (o.k === 'w') {
    payments = payments.filter(x => x.person_id !== o.p);
    if (v !== null) payments.push({ session_id: sessionId, person_id: o.p, amount: v });
    enqueue(() => api.setPayment(sessionId, o.p, v));
  } else if (!v) { // usuniecie pozycji — zapamietaj, co przywrocic
    const it = itemById(o.id);
    o.row = { name: it.name, orig_name: it.orig_name || null, qty: it.qty, unit_price: it.unit_price, position: it.position };
    o.as = Object.entries(sharesOf(o.id));
    items = items.filter(x => x !== it);
    assignments = assignments.filter(a => a.item_id !== it.id);
    enqueue(() => api.deleteItem(rid(o.id)));
  } else {
    const old = rid(o.id);
    const as = o.as;
    items = [...items, { ...o.row, id: old, session_id: sessionId }].sort((a, b) => a.position - b.position);
    assignments.push(...as.map(([p, sh]) => ({ item_id: old, person_id: p, session_id: sessionId, shares: sh })));
    const row = { ...o.row };
    enqueue(async () => {
      const added = await api.addItems(sessionId, [row]);
      if (!added[0]) throw new Error(t('nie udało się zapisać pozycji'));
      const id = added[0].id;
      alias[old] = id;
      for (const x of items) if (x.id === old) x.id = id;
      for (const a of assignments) if (a.item_id === old) a.item_id = id;
      for (const [p, sh] of as) await api.setAssignment(sessionId, id, p, sh);
    });
  }
}

// zwraca liczbe operacji pominietych, bo ktos inny zdazyl zmienic to samo
function applyOps(ops, forward, force) {
  let skipped = 0;
  for (const o of forward ? ops : [...ops].reverse()) {
    if (!force && !same(readOp(o), forward ? o.from : o.to)) { skipped++; continue; }
    writeOp(o, forward ? o.to : o.from);
  }
  return skipped;
}

// autos: osoby, ktorych wplata liczy sie sama i ma nadazyc za zmiana rachunku
function perform(label, ops, autos = currentAutos()) {
  applyOps(ops, true, true);
  const pay = rebalanceOps(autos);
  applyOps(pay, true, true);
  const all = [...ops, ...pay];
  if (all.length) {
    history.push({ label, ops: all });
    if (history.length > 100) history.shift();
    redoStack = [];
  }
  render();
}

function travel(from, to, forward) {
  const h = from.pop();
  if (!h) return;
  const skipped = applyOps(h.ops, forward);
  to.push(h);
  toast(skipped
    ? t('Część zmian pominięto — ktoś zdążył je zmienić')
    : t(forward ? 'Ponowiono' : 'Cofnięto') + ': ' + h.label);
  render();
}

// ---------- przypisania ----------
function setShares(itemId, next, label) {
  const old = sharesOf(itemId);
  if (Object.values(next).some(v => v > 9)) return toast(t('Najwyżej 9 sztuk lub udziałów na osobę'));
  const ops = [];
  for (const p of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if ((old[p] || 0) !== (next[p] || 0)) ops.push({ k: 'a', id: itemId, p, from: old[p] || 0, to: next[p] || 0 });
  }
  if (ops.length) perform(label, ops);
}

function toggleAssign(itemId, personId) {
  const item = itemById(itemId);
  const person = people.find(p => p.id === personId);
  if (!item || !person) return;
  const had = sharesOf(itemId)[personId];
  openId = null;
  setShares(itemId, tapShares(sharesOf(itemId), personId), person.name + (had ? ' − ' : ' + ') + item.name);
}

function stepShares(itemId, personId, d) {
  const item = itemById(itemId);
  const person = people.find(p => p.id === personId);
  if (!item || !person) return;
  setShares(itemId, changeShares(Number(item.qty), sharesOf(itemId), personId, d), person.name + (d > 0 ? ' + ' : ' − ') + item.name);
}

function clearShares(itemId) {
  const item = itemById(itemId);
  if (item) setShares(itemId, {}, t('Zdjęto wszystkich') + ': ' + item.name);
}

// pozycje, ktorych nikt nie wzial, dzielone rowno na wszystkich
function assignRest() {
  if (!people.length || !items.length) return toast(t('Brak osób lub pozycji'));
  const ops = [];
  for (const item of items) {
    if (Object.keys(sharesOf(item.id)).length) continue;
    for (const p of people) ops.push({ k: 'a', id: item.id, p: p.id, from: 0, to: 1 });
  }
  if (!ops.length) return toast(t('Wszystko już przypisane'));
  perform(t('Niczyje dla wszystkich'), ops);
}

// zmiana ilosci: reczny podzial na sztuki przestaje pasowac, wiec wraca do rownego
function qtyOps(item, from, to) {
  const s = sharesOf(item.id);
  const ops = [{ k: 'f', id: item.id, f: 'qty', from, to }];
  if (!isEven(s) && byPieces(from, Object.keys(s).length)) {
    for (const p in s) if (s[p] !== 1) ops.push({ k: 'a', id: item.id, p, from: s[p], to: 1 });
  }
  return ops;
}

// "4x Piwo" -> 4 osobne pozycje po 1 szt.
async function splitItem(item) {
  const qty = Number(item.qty);
  if (!Number.isInteger(qty) || qty < 2) return; // 2,5 porcji nie da sie rozbic na sztuki bez zmiany kwoty
  const rows = [];
  for (let k = 0; k < qty - 1; k++) {
    rows.push({ name: item.name, orig_name: item.orig_name, qty: 1, unit_price: item.unit_price, position: item.position });
  }
  try {
    await api.addItems(sessionId, rows);
    await api.updateItem(item.id, { qty: 1 });
    synced();
  } catch (e) { toast('Błąd: ' + e.message); }
}

// ---------- kto zaplacil ----------
// Baza trzyma tylko kwoty. Wplata liczy sie sama, jesli wyliczyla ja ta strona i nikt jej nie zmienil
// albo gdy wplaty to po prostu rachunek podzielony rowno. Kwot wpisanych przez kogos innego nie ruszamy.
const autoAmt = {};
function payRows() { return payments.filter(x => people.some(p => p.id === x.person_id)); }

// tyle powinny dac razem wplaty: rachunek bez napiwku wylozonego osobno przez osoby bez wplaty
function payTarget() {
  const paid = paidByPerson();
  let extra = 0;
  for (const p of people) if (!payments.some(x => x.person_id === p.id)) extra += paid[p.id];
  return Math.max(0, computeTotals().billTotal - extra);
}

function currentAutos() {
  const rows = payRows();
  const target = payTarget();
  const sum = rows.reduce((s, x) => s + Number(x.amount), 0);
  const equal = rows.every(x => Math.abs(Number(x.amount) - target / rows.length) < 0.011);
  if (Math.abs(sum - target) < 0.02 && equal) return rows.map(x => x.person_id);
  return rows.filter(x => same(autoAmt[x.person_id], Number(x.amount))).map(x => x.person_id);
}

function rebalanceOps(autos) {
  const rows = payRows();
  const auto = rows.filter(x => autos.includes(x.person_id));
  if (!auto.length) return [];
  const fixed = rows.filter(x => !autos.includes(x.person_id)).reduce((s, x) => s + Number(x.amount), 0);
  const parts = splitCents(payTarget() - fixed, auto.length);
  const ops = [];
  auto.forEach((x, i) => {
    autoAmt[x.person_id] = parts[i];
    if (!same(Number(x.amount), parts[i])) ops.push({ k: 'w', p: x.person_id, from: Number(x.amount), to: parts[i] });
  });
  return ops;
}

function togglePayer(personId) {
  const person = people.find(p => p.id === personId);
  const row = payments.find(x => x.person_id === personId);
  let autos = currentAutos();
  if (row) {
    const left = payRows().filter(x => x.person_id !== personId).map(x => x.person_id);
    autos = left.length === 1 ? left : autos.filter(id => id !== personId);
    perform(t('Nie płaci') + ': ' + person.name, [{ k: 'w', p: personId, from: Number(row.amount), to: null }], autos);
  } else {
    perform(t('Płaci') + ': ' + person.name, [{ k: 'w', p: personId, from: null, to: 0 }], [...autos, personId]);
  }
}

// ---------- wybor silnika AI ----------
const ENGINES = { auto: 'AI: automatycznie', gemini: 'AI: tylko Gemini', deepseek: 'AI: tylko DeepSeek' };
function aiEngine() {
  const v = localStorage.getItem('aiEngine');
  return ENGINES[v] ? v : 'auto';
}
// widoczne tylko dla administratorow; o tym, kto moze uzyc DeepSeeka, i tak decyduje serwer
async function addEngineSelect(after) {
  const { data } = await db.rpc('is_admin');
  if (!data) return;
  const sel = document.createElement('select');
  sel.id = 'ai-engine';
  sel.setAttribute('aria-label', 'Silnik AI');
  for (const [v, label] of Object.entries(ENGINES)) sel.add(new Option(t(label), v));
  sel.value = aiEngine();
  sel.onchange = () => localStorage.setItem('aiEngine', sel.value);
  after.insertAdjacentElement('afterend', sel);
}

// ---------- klucz AI (wlasny klucz Gemini per urzadzenie) ----------
function setupAiKey() {
  const cur = localStorage.getItem('geminiKey') || '';
  const key = prompt(
    'Analiza paragonów AI wymaga klucza Gemini.\n\n' +
    'Jak zdobyć darmowy klucz (2 min):\n' +
    '1. Wejdź na aistudio.google.com/apikey\n' +
    '2. Zaloguj się kontem Google\n' +
    '3. Kliknij "Create API key" i skopiuj klucz\n\n' +
    'Wklej klucz poniżej — zapisze się tylko na tym urządzeniu.\n' +
    '(pozostaw puste i OK, aby usunąć zapisany klucz)',
    cur
  );
  if (key === null) return;
  const k = key.trim();
  if (k) { localStorage.setItem('geminiKey', k); toast('Klucz zapisany na tym urządzeniu 🔑'); }
  else { localStorage.removeItem('geminiKey'); toast('Klucz usunięty'); }
}

// ---------- zdjęcie -> Gemini ----------
function showRetry(on) {
  const b = $('btn-retry-ai');
  if (b) b.classList.toggle('hidden', !on);
}

async function onPhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';
  try {
    const { base64, blob } = await downscale(file);
    lastPhoto = { base64, blob, stored: false };
  } catch {
    $('upload-status').textContent = '❌ Nie udało się odczytać zdjęcia.';
    return;
  }
  analyzePhoto();
}

// analiza ostatniego zdjecia - wolana tez przez "Sprobuj ponownie", bez wybierania pliku od nowa
async function analyzePhoto() {
  if (!lastPhoto) return;
  const status = $('upload-status');
  showRetry(false);
  status.innerHTML = '<span class="spinner">🤖 Analizuję paragon…</span>';
  const hadItems = items.length;

  try {
    // podglad zapisujemy tylko raz - ponowna proba nie dubluje miniatur
    if (!lastPhoto.stored) {
      try {
        const path = sessionId + '/' + Date.now() + '.jpg';
        const up = await db.storage.from('receipts').upload(path, lastPhoto.blob, { contentType: 'image/jpeg' });
        if (!up.error) {
          const url = SUPABASE_URL + '/storage/v1/object/public/receipts/' + path;
          const urls = Array.isArray(session.receipt_urls) ? session.receipt_urls : [];
          await api.updateSession(sessionId, { receipt_urls: [...urls, url] });
          lastPhoto.stored = true;
        }
      } catch (e2) { console.warn('Nie udalo sie zapisac podgladu paragonu', e2); }
    }

    // autoryzacja AI: zalogowany user (whitelist) albo wlasny klucz z tego urzadzenia
    const headers = { 'Content-Type': 'application/json' };
    try {
      const { data: sess } = await db.auth.getSession();
      if (sess && sess.session) headers.Authorization = 'Bearer ' + sess.session.access_token;
    } catch { /* niezalogowany */ }
    const userKey = localStorage.getItem('geminiKey') || undefined;

    const r = await fetch('/api/parse-receipt', {
      method: 'POST',
      headers,
      body: JSON.stringify({ image: lastPhoto.base64, mimeType: 'image/jpeg', userKey, engine: aiEngine() }),
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 403 && data.needKey) {
      status.innerHTML = '🔑 Analiza AI wymaga własnego (darmowego) klucza Gemini. Pozycje możesz też dodać ręcznie.';
      showRetry(true);
      setupAiKey();
      return;
    }
    if (!r.ok) throw new Error(data.error || ('Błąd API (' + r.status + ')'));

    const parsed = Array.isArray(data.items) ? data.items : [];
    if (!parsed.length) {
      status.textContent = 'Nie rozpoznano pozycji — spróbuj ponownie lub zrób wyraźniejsze zdjęcie.';
      showRetry(true);
      return;
    }

    const rows = parsed.map((it, idx) => {
      const orig = String(it.name || '').trim();
      const shown = String(it.name_pl || '').trim() || orig;
      return {
        name: shown,
        orig_name: orig && orig !== shown ? orig : null,
        qty: it.qty,
        unit_price: it.unit_price,
        position: hadItems + idx,
      };
    });
    const autos = currentAutos();
    await api.addItems(sessionId, rows);

    const extra = await applyReceiptMeta(data, hadItems);
    status.textContent = `✅ ${data.engine === 'deepseek' ? 'DeepSeek' : 'Gemini'}: rozpoznano ${parsed.length} pozycji — sprawdź i popraw w razie potrzeby.` + extra;
    api.announce(chan);
    await loadAll();
    if (!pending) { applyOps(rebalanceOps(autos), true, true); render(); }
  } catch (err) {
    status.textContent = '❌ ' + err.message;
    showRetry(true);
  }
}

// nazwa lokalu, kategoria i waluta wykryte przez AI - ustawiane tylko gdy uzytkownik sam nic nie wybral
async function applyReceiptMeta(data, hadItems) {
  const patch = {};
  const notes = [];

  const isDefaultName = !session.name || /^Rachunek(\s+\d+)?$/i.test(String(session.name).trim());
  if (data.merchant && isDefaultName) {
    patch.name = data.merchant;
    notes.push('nazwa: ' + data.merchant);
  }
  if (data.category && (!session.category || session.category === 'inne')) {
    patch.category = data.category;
    notes.push('kategoria: ' + data.category);
  }
  // waluta tylko na pustym rachunku, zeby nie przestawic juz policzonych pozycji
  if (data.currency && data.currency !== cur() && cur() === 'PLN' && !hadItems) {
    patch.currency = data.currency;
    const mid = await fetchNbpRate(data.currency);
    if (mid) patch.fx_rate = mid;
    notes.push('waluta: ' + data.currency + (mid ? ` (kurs NBP ${mid})` : ' — podaj kurs ręcznie'));
  }

  if (!Object.keys(patch).length) return '';
  try { await api.updateSession(sessionId, patch); }
  catch { return ''; }
  Object.assign(session, patch);
  return ' Ustawiono automatycznie — ' + notes.join(', ') + '.';
}

function downscale(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const MAX = 1280;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      canvas.toBlob((blob) => {
        resolve({ base64: dataUrl.split(',')[1], blob });
        URL.revokeObjectURL(img.src);
      }, 'image/jpeg', 0.8);
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

// ---------- render ----------
function render() {
  // nie nadpisuj, gdy ktos wlasnie edytuje pole ani w polowie dotkniecia (klikniecie trafiloby w proznie)
  if (pointerDown || committing || isFieldFocused()) { renderLater = true; return; }
  renderLater = false;
  const focusId = document.activeElement && document.activeElement.id;
  if (!people.some(p => p.id === curId)) {
    const me = session.group_id ? localStorage.getItem('me-' + session.group_id) : null;
    curId = people.some(p => p.id === me) ? me : (people[0] ? people[0].id : null);
  }

  const sn = $('session-name');
  if (sn && document.activeElement !== sn) sn.value = session.name || '';

  renderPeople();
  renderReceipts();
  renderCurrency();
  renderItems();
  renderTip();
  renderPayers();
  renderSummary();
  renderBar();
  const f = focusId && $(focusId);
  if (f && document.activeElement !== f) f.focus({ preventScroll: true });
}

function renderReceipts() {
  const box = $('receipt-thumbs');
  if (!box) return;
  box.innerHTML = '';
  const urls = Array.isArray(session && session.receipt_urls) ? session.receipt_urls : [];
  for (const url of urls) {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Paragon';
    img.loading = 'lazy';
    a.appendChild(img);
    box.appendChild(a);
  }
}

function renderPeople() {
  const box = $('people-list');
  box.innerHTML = '';
  if (!people.length) box.innerHTML = '<span class="muted small">' + t('Dodaj osoby, które się składają') + '</span>';
  for (const p of people) {
    // usuwa tylko ✕ - klikniecie w imie nie kasuje osoby przez przypadek
    const chip = document.createElement('span');
    chip.className = 'chip person';
    chip.style.setProperty('--c', colorOf(p.id));
    chip.textContent = p.name;
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '✕';
    x.title = t('Usuń osobę');
    x.onclick = () => removePerson(p.id);
    chip.appendChild(x);
    box.appendChild(chip);
  }
}

// ---------- osoby w kolorach ----------
const COLORS = ['#b9b4ff', '#7fdcbc', '#ffb59a', '#f7a8c9', '#ffd166', '#93c9ff', '#c6df7a', '#d9c2a8'];
const colorOf = (id) => COLORS[Math.max(0, people.findIndex(p => p.id === id)) % COLORS.length];
// najkrotszy poczatek imienia, ktory odroznia osobe od pozostalych
function initials(id) {
  const n = (people.find(p => p.id === id) || { name: '?' }).name;
  let k = 1;
  while (k < Math.min(4, n.length) && people.some(o => o.id !== id && o.name.slice(0, k).toLowerCase() === n.slice(0, k).toLowerCase())) k++;
  return n.slice(0, k);
}
const num2 = (n) => Number(n).toLocaleString('pl-PL', { maximumFractionDigits: 2, useGrouping: false });
const avatar = (id, extra = '') => `<span class="av" style="--c:${colorOf(id)}">${escapeHtml(initials(id))}${extra}</span>`;
const PEN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-5L16 4l4 4L9 19z"/></svg>';

function stepper(item, p, s, key) {
  const v = s[p.id] || 0;
  const n = Object.keys(s).length;
  const shown = v && byPieces(Number(item.qty), n) ? num2(item.qty * v / sumShares(s)) : v;
  const name = escapeHtml(p.name);
  return `<div class="step${v ? ' mine' : ''}" style="--c:${colorOf(p.id)}">${avatar(p.id)}<span class="grow">${name}${v ? `<small>${fmtC(item.qty * item.unit_price * v / sumShares(s))}</small>` : ''}</span>`
    + `<button id="${key}m-${p.id}" data-act="step" data-p="${p.id}" data-d="-1" aria-label="${name}: ${t('odejmij')}"${v ? '' : ' aria-disabled="true"'}>−</button><output>${shown}</output>`
    + `<button id="${key}p-${p.id}" data-act="step" data-p="${p.id}" data-d="1" aria-label="${name}: ${t('dodaj')}">+</button></div>`;
}

function renderItems() {
  const pick = $('person-pick');
  pick.innerHTML = people.map(p =>
    `<button id="pick-${p.id}" data-pick="${p.id}" style="--c:${colorOf(p.id)}" aria-pressed="${p.id === curId}"><i></i>${escapeHtml(p.name)}</button>`).join('')
    + `<button id="pick-add" data-pick="" aria-label="${t('Dodaj osobę')}">+</button>`;
  pick.classList.toggle('hidden', !items.length);

  const hint = $('assign-hint');
  const me = people.find(p => p.id === curId);
  hint.textContent = me
    ? `${t('Dotknij pozycji, które ma')} ${me.name}. ${t('Jedno dotknięcie bierze całość.')}`
    : t('Dodaj osoby, żeby przypisać im pozycje.');
  hint.classList.toggle('hidden', !items.length);

  const box = $('items-list');
  if (!items.length) {
    box.innerHTML = '<p class="muted small">' + t('Brak pozycji — wgraj zdjęcie paragonu lub dodaj ręcznie.') + '</p>';
    return;
  }
  box.innerHTML = items.map((item) => {
    const id = item.id;
    const s = sharesOf(id);
    const ids = people.filter(p => s[p.id]).map(p => p.id);
    const total = sumShares(s);
    const pieces = byPieces(Number(item.qty), ids.length);
    const split = pieces && ids.length > 1;
    const mine = !!s[curId];
    const edit = rid(editId) === id;
    const open = rid(openId) === id;
    const name = escapeHtml(item.name);
    const who = ids.map(p => avatar(p, split ? ' ' + num2(item.qty * s[p] / total) : (s[p] > 1 && ids.length > 1 ? ' ×' + s[p] : ''))).join('');
    const orig = item.orig_name && item.orig_name !== item.name ? escapeHtml(item.orig_name) : '';

    return `<div class="item${mine ? ' mine' : ''}" data-id="${id}" style="--c:${colorOf(curId)}">
      <div class="item-row">
        <button class="item-tap" id="tap-${id}" data-act="tap" aria-pressed="${mine}"><span class="grow">${name}<small>${num2(item.qty)} × ${fmtC(item.unit_price)}${orig ? ' · ' + orig : ''}</small></span><span class="who">${who || `<span class="none">${t('niczyje')}</span>`}</span><b class="item-total">${fmtC(item.qty * item.unit_price)}</b></button>
        <button class="item-pen" id="pen-${id}" data-act="edit" aria-expanded="${edit}" aria-label="${t('Edytuj')}: ${name}">${PEN}</button>
      </div>`
      + (split && !edit ? `<button class="btn-split" id="open-${id}" data-act="open" aria-expanded="${open}">${open ? t('Gotowe') : t('Nie po równo? Zmień sztuki')}</button>` : '')
      + (split && open && !edit ? `<div class="item-steps">${people.filter(p => s[p.id]).map(p => stepper(item, p, s, 'o')).join('')}</div>` : '')
      + (edit ? `<div class="item-edit">
        <label class="wide">${t('Nazwa')}<input type="text" id="ed-name" data-f="name" maxlength="120" value="${name}"></label>
        ${orig ? `<button class="orig-name wide" id="ed-orig" data-act="orig">🧾 ${orig} — ${t('użyj nazwy z paragonu')}</button>` : ''}
        <div><label for="ed-qty">${t('Ilość')}</label><div class="qty"><button id="qty-m" data-act="qty" data-d="-1" aria-label="${t('Ilość')}: ${t('odejmij')}">−</button><input type="text" inputmode="decimal" id="ed-qty" data-f="qty" value="${num2(item.qty)}"><button id="qty-p" data-act="qty" data-d="1" aria-label="${t('Ilość')}: ${t('dodaj')}">+</button></div></div>
        <label>${t('Cena za sztukę')}<input type="text" inputmode="decimal" id="ed-price" data-f="unit_price" value="${num2(item.unit_price)}"></label>
        ${people.length ? `<div class="wide"><p class="muted small">${t('Kto to miał? + dodaje, − odejmuje')} (${pieces ? t('sztuki') : t('udziały')})</p>${people.map(p => stepper(item, p, s, 'e')).join('')}</div>` : ''}
        ${ids.length ? `<button class="btn-split" id="ed-clear" data-act="clear">${t('Zdejmij wszystkich')}</button>` : '<span></span>'}
        ${Number.isInteger(Number(item.qty)) && item.qty > 1 ? `<button class="btn-split" id="ed-split" data-act="split">${t('Rozdziel na')} ${item.qty} × 1 ${t('szt.')}</button>` : '<span></span>'}
        <button class="btn-small btn-danger" id="ed-del" data-act="del">${t('Usuń pozycję')}</button>
        <button class="btn-small" id="ed-done" data-act="edit">${t('Gotowe')}</button>
      </div>` : '') + '</div>';
  }).join('');
}

// pasek na dole: ile ma wybrana osoba, ile jest niczyje, cofanie
function renderBar() {
  $('split-bar').classList.toggle('hidden', !items.length || !people.length);
  const tot = computeTotals();
  const me = people.find(p => p.id === curId);
  $('bar-me').textContent = me ? `${me.name}: ${fmtC(tot.shares[me.id])}` : '';
  const left = $('bar-left');
  left.textContent = tot.unassignedSum > 0.005 ? `${t('Niczyje')}: ${fmtC(tot.unassignedSum)}` : t('Wszystko przypisane');
  left.classList.toggle('ok', tot.unassignedSum <= 0.005);
  $('bar-last').textContent = history.length ? history[history.length - 1].label : t('Brak zmian do cofnięcia');
  $('btn-undo').setAttribute('aria-disabled', String(!history.length));
  $('btn-redo').setAttribute('aria-disabled', String(!redoStack.length));
}

// ---------- obsluga dotyku i pol ----------
let pointerDown = false;
let renderLater = false;
let committing = false; // trwa zdarzenie change: przebudowa listy teraz zabralaby fokus nastepnemu polu
let field = null; // {from, autos} pola, ktore jest wlasnie edytowane

function isFieldFocused() {
  const ae = document.activeElement;
  return !!ae && ae.tagName === 'INPUT' && !!(ae.closest('#items-list') || ae.closest('#payer-rows'));
}
const parseNum = (v) => Math.max(0, parseFloat(String(v).replace(/\s/g, '').replace(',', '.')) || 0);

function bindSplitUI() {
  const flush = () => setTimeout(() => { if (renderLater) render(); }, 60);
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { pointerDown = false; flush(); }, true);
  document.addEventListener('focusout', flush);
  // telefon schowany w trakcie pisania: zatwierdz pole, zeby kwota nie przepadla
  document.addEventListener('visibilitychange', () => { if (document.hidden) commitField(); });

  $('person-pick').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (!b.dataset.pick) { $('person-name').focus(); return; }
    commitField();
    curId = b.dataset.pick;
    render();
  });

  $('items-list').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    commitField(); // na iOS dotkniecie przycisku nie zabiera fokusu z pola
    const id = b.closest('.item').dataset.id;
    const item = itemById(id);
    if (!item) return render();
    const d = Number(b.dataset.d);
    const act = b.dataset.act;
    if (act === 'tap') { if (curId) toggleAssign(id, curId); else $('person-name').focus(); }
    else if (act === 'edit') { editId = rid(editId) === item.id ? null : item.id; openId = null; render(); }
    else if (act === 'open') { openId = rid(openId) === item.id ? null : item.id; render(); }
    else if (act === 'step') stepShares(id, b.dataset.p, d);
    else if (act === 'clear') clearShares(id);
    else if (act === 'del') removeItem(id);
    else if (act === 'split') { editId = null; splitItem(item); }
    else if (act === 'orig') perform(t('Edycja') + ': ' + item.orig_name, [{ k: 'f', id, f: 'name', from: item.name, to: item.orig_name }]);
    else if (act === 'qty') {
      const from = Number(item.qty);
      const to = Math.round((from + d) * 1000) / 1000;
      if (to >= 1) perform(t('Zmiana ilości') + ': ' + item.name, qtyOps(item, from, to));
    }
  });

  $('btn-undo').onclick = () => { commitField(); travel(history, redoStack, false); };
  $('btn-redo').onclick = () => { commitField(); travel(redoStack, history, true); };

  // Jedno wejscie w pole = jeden zapis i jeden krok cofania. W trakcie pisania liczymy tylko na ekranie.
  const view = $('view-session');
  view.addEventListener('focusin', (e) => {
    const el = e.target;
    const id = el.closest('.item') && el.closest('.item').dataset.id;
    if (el.dataset.f && itemById(id)) field = { from: itemById(id)[el.dataset.f], autos: currentAutos() };
    else if (el.dataset.w) field = { from: readOp({ k: 'w', p: el.dataset.w }), autos: currentAutos() };
    else if (el.id === 'tip-input') field = { from: Number(session.tip) || 0, autos: currentAutos() };
  });
  view.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.dataset.f || e.target.dataset.w || e.target.id === 'tip-input')) e.target.blur(); });
  view.addEventListener('input', (e) => {
    const el = e.target;
    const f = el.dataset.f;
    if (!f || f === 'name') return;
    const item = itemById(el.closest('.item').dataset.id);
    if (!item) return;
    item[f] = f === 'qty' ? Math.max(1, parseNum(el.value)) : parseNum(el.value);
    el.closest('.item').querySelector('.item-total').textContent = fmtC(item.qty * item.unit_price);
    renderSummary();
    renderBar();
  });
  view.addEventListener('change', (e) => {
    if (!field) return;
    committing = true;
    try { commit(e.target); } finally { committing = false; flush(); }
  });
  function commit(el) {
    const { from, autos } = field;
    if (el.dataset.f) {
      const f = el.dataset.f;
      const item = itemById(el.closest('.item').dataset.id);
      if (!item) return;
      const label = t('Edycja') + ': ' + item.name;
      if (f === 'name') {
        const to = el.value.trim();
        if (to && to !== from) perform(label, [{ k: 'f', id: item.id, f, from, to }], autos);
      } else {
        const v = parseNum(el.value);
        if (f === 'qty' && v < 1) toast(t('Ilość musi wynosić co najmniej 1. Przy wadze wpisz 1 i kwotę całej pozycji.'), 5000);
        const to = f === 'qty' ? Math.max(1, v) : v;
        if (!same(Number(from), to)) perform(label, f === 'qty' ? qtyOps(item, Number(from), to) : [{ k: 'f', id: item.id, f, from: Number(from), to }], autos);
      }
    } else if (el.dataset.w) {
      const p = el.dataset.w;
      const label = t('Wpłata') + ': ' + (people.find(x => x.id === p) || {}).name;
      // puste pole = policz sam
      if (!el.value.trim()) return perform(label, [], [...autos, p]);
      const to = Math.round(parseNum(el.value) * 100) / 100;
      delete autoAmt[p];
      if (!same(from, to)) perform(label, [{ k: 'w', p, from, to }], autos.filter(x => x !== p));
    } else if (el.id === 'tip-input') {
      const to = parseNum(el.value);
      if (!same(from, to)) perform(t('Zmiana napiwku'), [{ k: 't', from, to }], autos);
    }
  }
}

// zatwierdza edytowane pole (blur wywoluje zdarzenie change)
function commitField() {
  const ae = document.activeElement;
  if (ae && ae.tagName === 'INPUT' && (isFieldFocused() || ae.id === 'tip-input')) ae.blur();
}

function mkInput(type, value, cls) {
  const el = document.createElement('input');
  el.type = type;
  el.value = value;
  el.className = cls;
  return el;
}

function renderTip() {
  if (document.activeElement !== $('tip-input')) $('tip-input').value = session.tip || '';
  $('tip-prop').classList.toggle('active', session.tip_mode === 'proportional');
  $('tip-equal').classList.toggle('active', session.tip_mode === 'equal');
  const cn = $('tip-cur');
  if (cn) cn.textContent = cur() === 'PLN' ? 'zł' : cur();

  // kto faktycznie dzieli napiwek — osoby bez pozycji na tym rachunku sa pomijane,
  // wiec warto to pokazac, zeby nie trzeba bylo tego zgadywac z podsumowania
  const info = $('tip-who');
  if (info) {
    const tip = Number(session.tip) || 0;
    if (tip > 0 && people.length) {
      const tt = computeTotals();
      const inTip = people.filter(p => tt.tipShares[p.id] > 0.005);
      const outTip = people.filter(p => tt.tipShares[p.id] <= 0.005);
      info.textContent = t('Napiwek dzielą') + ': ' + inTip.map(p => p.name).join(', ')
        + (outTip.length ? '  ·  ' + outTip.map(p => p.name).join(', ') + ' ' + t('— bez pozycji na tym rachunku') : '');
      info.classList.remove('hidden');
    } else {
      info.classList.add('hidden');
    }
  }

  $('tip-more').classList.toggle('hidden', !(Number(session.tip) > 0));
  const box = $('tip-payers');
  if (!box) return;
  box.innerHTML = '';
  if (!people.length) {
    box.innerHTML = '<span class="muted small">' + t('Najpierw dodaj osoby') + '</span>';
    return;
  }
  const tp = tipPayerIds();
  for (const p of people) {
    const on = tp.indexOf(p.id) !== -1;
    const chip = document.createElement('button');
    chip.className = 'chip assignable person' + (on ? ' on' : '');
    chip.style.setProperty('--c', colorOf(p.id));
    const share = on && tp.length > 1 ? ' ' + fmtC((Number(session.tip) || 0) / tp.length) : '';
    chip.textContent = p.name + share;
    chip.onclick = () => toggleTipPayer(p.id);
    box.appendChild(chip);
  }
}

function toggleTipPayer(personId) {
  const tp = tipPayerIds();
  const to = tp.includes(personId) ? tp.filter(id => id !== personId) : [...tp, personId];
  perform(t('Kto wyłożył napiwek'), [{ k: 'y', from: tp.join(), to: to.join() }]);
}

// oblicza koszty pozycji + napiwek per osoba
function computeTotals() {
  const shares = {}; // person_id -> kwota z pozycji
  for (const p of people) shares[p.id] = 0;

  let unassignedSum = 0;
  for (const item of items) {
    const cost = item.qty * item.unit_price;
    const assigned = assignments.filter(a => a.item_id === item.id && shares[a.person_id] !== undefined);
    if (!assigned.length) { unassignedSum += cost; continue; }
    const totalSh = assigned.reduce((s, a) => s + (a.shares || 1), 0);
    for (const a of assigned) shares[a.person_id] += cost * (a.shares || 1) / totalSh;
  }

  const itemsTotal = items.reduce((s, it) => s + it.qty * it.unit_price, 0);
  const assignedTotal = itemsTotal - unassignedSum;
  const tip = Number(session.tip) || 0;

  // napiwek dziela osoby, ktore cos jadly; jesli nikt nic nie ma - wszyscy po rowno
  // (ta sama regula co w rozliczeniu grupy, inaczej salda sie rozjezdzaja)
  const eaters = people.filter(p => shares[p.id] > 0.005);
  const tipCrowd = eaters.length ? eaters : people;

  const owed = {}; // person_id -> laczna kwota do zaplaty (pozycje + napiwek)
  const tipShares = {};
  let grand = 0;
  for (const p of people) {
    let tipShare = 0;
    if (tip > 0 && tipCrowd.some(x => x.id === p.id)) {
      tipShare = session.tip_mode === 'equal'
        ? tip / tipCrowd.length
        : (assignedTotal > 0 ? (shares[p.id] / assignedTotal) * tip : tip / tipCrowd.length);
    }
    owed[p.id] = shares[p.id] + tipShare;
    tipShares[p.id] = tipShare;
    grand += owed[p.id];
  }
  // billTotal = wszystko, co realnie widnieje na rachunku (razem z pozycjami niczyimi)
  const billTotal = itemsTotal + tip;
  return { shares, tipShares, owed, grand, unassignedSum, tip, itemsTotal, billTotal };
}

function renderPayers() {
  const chipsBox = $('payer-chips');
  const rowsBox = $('payer-rows');
  if (!chipsBox || !rowsBox) return;
  chipsBox.innerHTML = '';
  rowsBox.innerHTML = '';

  if (!people.length) {
    chipsBox.innerHTML = '<span class="muted small">' + t('Najpierw dodaj osoby') + '</span>';
    return;
  }

  for (const p of people) {
    const isPayer = payments.some(x => x.person_id === p.id);
    const chip = document.createElement('button');
    chip.className = 'chip assignable person' + (isPayer ? ' on' : '');
    chip.style.setProperty('--c', colorOf(p.id));
    chip.textContent = p.name;
    chip.onclick = () => togglePayer(p.id);
    chipsBox.appendChild(chip);
  }

  for (const pay of payments) {
    const person = people.find(p => p.id === pay.person_id);
    if (!person) continue;
    const row = document.createElement('div');
    row.className = 'row payer-row';
    const label = document.createElement('span');
    label.className = 'payer-name';
    label.textContent = person.name;
    const input = mkInput('text', num2(pay.amount), 'i-price');
    input.inputMode = 'decimal';
    input.id = 'pay-' + pay.person_id;
    input.dataset.w = pay.person_id;
    input.setAttribute('aria-label', person.name);
    const zl = document.createElement('span');
    zl.textContent = cur() === 'PLN' ? 'zł' : cur();
    row.append(label, input, zl);
    rowsBox.appendChild(row);
  }
  if (payRows().length > 1) {
    const info = document.createElement('p');
    info.className = 'muted small pay-info';
    info.textContent = t('Wpisz kwotę jednej osobie, reszta przeliczy się sama. Puste pole też liczy się samo.');
    rowsBox.appendChild(info);
  }
}

function renderSummary() {
  const box = $('summary');
  const setBox = $('settlement');
  box.innerHTML = '';
  if (setBox) setBox.innerHTML = '';

  if (!people.length || !items.length) {
    box.innerHTML = '<p class="muted small">' + t('Dodaj osoby i pozycje, aby zobaczyć podział.') + '</p>';
    return;
  }

  const tt = computeTotals();
  const t2 = tt;

  for (const p of people) {
    const rate = effectiveRate();
    const plnTxt = cur() !== 'PLN' && rate ? `<span class="details">≈ ${fmt(t2.owed[p.id] * rate)} zł</span>` : '';
    const row = document.createElement('div');
    row.className = 'summary-row clickable';
    row.innerHTML = `<span><span class="chev">▸</span> ${avatar(p.id)} ${escapeHtml(p.name)}${t2.tip > 0 ? `<span class="details">${t('pozycje')} ${fmtC(t2.shares[p.id])} + ${t('napiwek')} ${fmtC(t2.tipShares[p.id])}</span>` : ''}</span><span class="amount-col"><strong>${fmtC(t2.owed[p.id])}</strong>${plnTxt}</span>`;

    // szczegoly: dokladna lista pozycji tej osoby
    const det = document.createElement('div');
    det.className = 'person-details hidden';
    const lines = [];
    for (const item of items) {
      const as = assignments.filter(a => a.item_id === item.id);
      const mine = as.find(a => a.person_id === p.id);
      if (!mine) continue;
      const totalSh = as.reduce((s, a) => s + (a.shares || 1), 0);
      const cost = item.qty * item.unit_price * (mine.shares || 1) / totalSh;
      const shareTxt = totalSh > 1 ? ` <span class="muted">(${mine.shares || 1}/${totalSh} ${t('udz.')})</span>` : '';
      lines.push(`<div class="pd-row"><span>${escapeHtml(item.name)}${shareTxt}</span><span>${fmtC(cost)}</span></div>`);
    }
    if (t2.tipShares[p.id] > 0.005) lines.push(`<div class="pd-row"><span>${t('Napiwek')}</span><span>${fmtC(t2.tipShares[p.id])}</span></div>`);
    det.innerHTML = lines.join('') || '<div class="pd-row"><span class="muted">' + t('Brak przypisanych pozycji') + '</span></div>';

    row.onclick = () => {
      det.classList.toggle('hidden');
      row.classList.toggle('open');
    };
    box.appendChild(row);
    box.appendChild(det);
  }

  const rateT = effectiveRate();
  const totalRow = document.createElement('div');
  totalRow.className = 'summary-row total';
  totalRow.innerHTML = `<span>${t('Razem')}</span><span class="amount-col"><span>${fmtC(t2.grand)}</span>${cur() !== 'PLN' && rateT ? `<span class="details">≈ ${fmt(t2.grand * rateT)} zł (${rateT.toFixed(4)})</span>` : ''}</span>`;
  box.appendChild(totalRow);
  if (cur() !== 'PLN' && !rateT) {
    const w = document.createElement('p');
    w.className = 'warn';
    w.textContent = '⚠️ Podaj kurs albo kwotę zapłaconą w PLN, aby przeliczyć na złotówki.';
    box.appendChild(w);
  }

  if (t2.unassignedSum > 0.005) {
    const w = document.createElement('p');
    w.className = 'warn';
    w.textContent = `⚠️ ${t('Nieprzypisane pozycje')}: ${fmtC(t2.unassignedSum)} ${t('(nie wliczone do podziału)')}`;
    box.appendChild(w);
  }

  renderSettlement(t2);
}

// kto komu ile oddaje (na podstawie wplat)
function renderSettlement(tot) {
  const box = $('settlement');
  if (!box || (!payments.length && !tipPayerIds().length)) return;

  const paid = paidByPerson();
  const paidTotal = Object.values(paid).reduce((s, x) => s + x, 0);

  const h = document.createElement('h3');
  h.className = 'settle-title';
  h.textContent = t('Rozliczenie');
  box.appendChild(h);

  const diff = Math.round((paidTotal - tot.billTotal) * 100) / 100;
  if (Math.abs(diff) > api.billTolerance(tot.billTotal)) {
    const info = document.createElement('p');
    info.className = 'warn';
    info.textContent = diff > 0
      ? `⚠️ Wyłożono ${fmtC(paidTotal)}, a rachunek to ${fmtC(tot.billTotal)} — o ${fmtC(diff)} za dużo.`
      : `⚠️ Wyłożono ${fmtC(paidTotal)}, a rachunek to ${fmtC(tot.billTotal)} — o ${fmtC(-diff)} za mało.`;
    box.appendChild(info);

    // nadwyzka to najczesciej napiwek, ktorego nie ma na paragonie — jednym tapnieciem do pola napiwku
    if (diff > 0.005) {
      const btn = document.createElement('button');
      btn.className = 'btn-small';
      btn.textContent = `➕ ${t('Dopisz różnicę do napiwku')} (${fmtC(diff)})`;
      btn.title = t('Jeśli to nie napiwek, tylko pominięta pozycja — dodaj ją do pozycji.');
      btn.onclick = async () => {
        const newTip = Math.round(((Number(session.tip) || 0) + diff) * 100) / 100;
        try {
          await api.updateSession(sessionId, { tip: newTip });
          toast(t('Napiwek') + ': ' + fmtC(newTip));
          synced();
        } catch (e) { toast('Błąd: ' + e.message); }
      };
      box.appendChild(btn);
    }
  }

  // net > 0: nadplacil (dostaje zwrot), net < 0: oddaje
  const nets = people.map(p => ({ name: p.name, net: Math.round((paid[p.id] - tot.owed[p.id]) * 100) / 100 }));
  const debtors = nets.filter(x => x.net < -0.005).map(x => ({ ...x, net: -x.net })).sort((a, b) => b.net - a.net);
  const creditors = nets.filter(x => x.net > 0.005).sort((a, b) => b.net - a.net);

  if (!debtors.length) {
    const ok = document.createElement('p');
    ok.className = 'muted small';
    ok.textContent = t('Wszystko rozliczone ✅');
    box.appendChild(ok);
    return;
  }

  let di = 0, ci = 0;
  while (di < debtors.length && ci < creditors.length) {
    const amount = Math.min(debtors[di].net, creditors[ci].net);
    if (amount > 0.005) {
      const row = document.createElement('div');
      row.className = 'settle-row';
      row.innerHTML = `<span>${escapeHtml(debtors[di].name)} → ${escapeHtml(creditors[ci].name)}</span><strong>${fmtC(amount)}</strong>`;
      box.appendChild(row);
    }
    debtors[di].net -= amount;
    creditors[ci].net -= amount;
    if (debtors[di].net <= 0.005) di++;
    if (creditors[ci].net <= 0.005) ci++;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
