// Podzial jednej pozycji miedzy osoby. Czyste funkcje, bez DOM i bazy — testy: node --test
//
// shares = { person_id: liczba }. Koszt osoby to zawsze kwota × udzial / suma udzialow,
// wiec cala pozycja jest rozliczona niezaleznie od tego, jakie to liczby.
// Przy kilku sztukach (3 steki) udzialy licza sztuki i sumuja sie do ilosci;
// dopoki wszyscy maja po rowno, trzymamy same jedynki.

export const sumShares = (s) => Object.values(s).reduce((a, b) => a + b, 0);
export const isEven = (s) => new Set(Object.values(s)).size < 2;
// czy da sie dzielic na cale sztuki: ilosc calkowita i co najmniej jedna sztuka na osobe
export const byPieces = (qty, n) => qty > 1 && Number.isInteger(qty) && n <= qty;

const allOnes = (s) => Object.fromEntries(Object.keys(s).map(k => [k, 1]));

// dotkniecie pozycji: dodaje albo zdejmuje osobe, reszta dzieli sie po rowno
export function tapShares(shares, p) {
  const s = { ...shares };
  if (s[p]) delete s[p]; else s[p] = 1;
  return allOnes(s);
}

// + / − przy osobie: dodaje ja, dokłada sztuke albo odejmuje; ostatnia sztuka zdejmuje osobe
export function changeShares(qty, shares, p, d) {
  const s = { ...shares };
  const ids = Object.keys(s);
  const n = ids.length;

  if (!s[p]) {
    if (d < 0) return s;
    if (isEven(s) || !byPieces(qty, n + 1) || sumShares(s) !== qty) return allOnes({ ...s, [p]: 1 });
    const rich = ids.sort((a, b) => s[b] - s[a])[0]; // sztuke oddaje ten, kto ma najwiecej
    s[rich]--;
    s[p] = 1;
    return s;
  }

  if (!byPieces(qty, n)) { // udzialy, np. "je za dwoje"
    s[p] += d;
    if (s[p] <= 0) delete s[p];
    // po zdjeciu osoby znow starcza sztuk dla wszystkich — wracamy do rownego podzialu
    const left = Object.keys(s).length;
    return left === 1 || (left < n && byPieces(qty, left)) ? allOnes(s) : s;
  }

  if (n === 1) return d < 0 ? {} : s; // jedna osoba i tak ma calosc

  const others = ids.filter(k => k !== p);
  if (d < 0 && qty * s[p] / sumShares(s) <= 1) {
    const even = isEven(s);
    const poor = others.sort((a, b) => s[a] - s[b])[0];
    if (!even) s[poor] += s[p];
    delete s[p];
    return Object.keys(s).length === 1 ? allOnes(s) : s;
  }

  // rowny podzial zamieniamy na sztuki; reszta z dzielenia idzie w kierunku klikniecia
  if (sumShares(s) !== qty) {
    const base = Math.floor(qty / n);
    const rest = qty - base * n;
    const order = d > 0 ? [p, ...others] : [...others, p];
    order.forEach((k, i) => { s[k] = base + (i < rest ? 1 : 0); });
    if (rest) return s;
  }
  const o = others.sort((a, b) => (d > 0 ? s[b] - s[a] : s[a] - s[b]))[0];
  if (d > 0 && s[o] > 1) { s[p]++; s[o]--; }
  if (d < 0) { s[o]++; if (!--s[p]) delete s[p]; }
  return s;
}

// kwota na n rownych czesci co do grosza (nadwyzka groszy trafia do pierwszych)
export function splitCents(amount, n) {
  const c = Math.max(0, Math.round(amount * 100));
  return Array.from({ length: n }, (_, i) => (Math.floor(c / n) + (i < c % n ? 1 : 0)) / 100);
}
