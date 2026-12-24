# ParagonSplit — instrukcja wdrożenia (wszystko darmowe)

Aplikacja: zdjęcie paragonu → AI rozpoznaje pozycje → każdy na swoim telefonie zaznacza co jego → podsumowanie kto ile płaci. Działa jako PWA (instalacja na Androidzie i iOS).

Potrzebujesz 3 darmowych kont: **Supabase** (baza), **Google AI Studio** (klucz Gemini), **Vercel** (hosting). Całość ~15 minut.

---

## Krok 1: Supabase (baza danych, ~5 min)

1. Wejdź na https://supabase.com → zaloguj się GitHubem → **New project**
   - Nazwa dowolna (np. `paragon-split`), hasło do bazy wygeneruj i zapisz, region: `Central EU (Frankfurt)`.
2. Po utworzeniu projektu: lewe menu → **SQL Editor** → **New query** → wklej całą zawartość pliku `supabase-setup.sql` → **Run**. Powinno pokazać "Success".
3. Lewe menu → ikona koła zębatego (**Project Settings**) → **API**:
   - skopiuj **Project URL** (np. `https://abcdefgh.supabase.co`)
   - skopiuj klucz **anon public**
4. Otwórz plik `config.js` w tym projekcie i wklej oba do środka:

```js
window.APP_CONFIG = {
  SUPABASE_URL: 'https://abcdefgh.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...'
};
```

Klucz anon jest publiczny z założenia — może być w kodzie strony.

## Krok 2: Klucz Gemini (AI do paragonów, ~2 min)

1. Wejdź na https://aistudio.google.com/apikey → zaloguj się kontem Google.
2. **Create API key** → skopiuj klucz (zaczyna się od `AIza...`).
3. Nigdzie go nie wklejaj do kodu — trafi do Vercel jako zmienna środowiskowa (krok 3).

Darmowy limit Gemini Flash wystarcza na setki paragonów miesięcznie.

## Krok 3: Vercel (hosting, ~5 min)

1. Wrzuć folder projektu na GitHub jako nowe repozytorium (np. `paragon-split`):
   ```
   git init
   git add .
   git commit -m "ParagonSplit"
   git branch -M main
   git remote add origin https://github.com/TWOJ-LOGIN/paragon-split.git
   git push -u origin main
   ```
2. Wejdź na https://vercel.com → zaloguj się GitHubem → **Add New → Project** → wybierz repo `paragon-split` → **Import**.
3. Przed kliknięciem Deploy rozwiń **Environment Variables** i dodaj:
   - Name: `GEMINI_API_KEY`
   - Value: klucz z kroku 2
4. **Deploy**. Po ~1 min dostaniesz adres typu `https://paragon-split.vercel.app`.

Każdy `git push` automatycznie wdraża nową wersję.

## Krok 4: Instalacja jak aplikacja (PWA)

- **Android (Chrome):** otwórz adres aplikacji → menu ⋮ → **Dodaj do ekranu głównego** / **Zainstaluj aplikację**. Chrome często sam zaproponuje instalację.
- **iOS (Safari):** otwórz adres → przycisk Udostępnij (kwadrat ze strzałką) → **Dodaj do ekranu początkowego**.

---

## Jak się używa

1. Otwórz aplikację → **Nowy rachunek** → powstaje unikalny link (`...?s=UUID`).
2. **Udostępnij** → wyślij link znajomym (WhatsApp/Messenger itd.). Każdy widzi to samo na żywo.
3. Zrób zdjęcie paragonu → AI wypisze pozycje (możesz je poprawić, usunąć, dodać ręcznie).
4. Dodaj imiona osób.
5. Przy każdej pozycji dotknij imion, które się na nią składają — koszt dzieli się równo między zaznaczonych.
   - Pozycja typu **4 × Piwo**: przypisz całość jednej osobie albo kliknij **„Rozdziel na 4 × 1 szt."** i przypisuj każdą sztukę osobno.
6. Wpisz napiwek (opcjonalnie) — dzielony **proporcjonalnie** do zamówień albo **po równo**.
7. Podsumowanie na dole pokazuje, kto ile płaci.

## Uwagi

- Bezpieczeństwo sesji: link zawiera niezgadywalny UUID — kto ma link, ten ma dostęp. Nie wrzucaj linku publicznie.
- Darmowe limity: Supabase (500 MB bazy), Vercel (100 GB transferu/mies.), Gemini (limit dzienny darmowego tier) — na prywatne użycie aż nadto.
- Stare sesje możesz czyścić w Supabase: Table Editor → sessions → usuń wiersze (kasują się kaskadowo z pozycjami).

## Aktualizacja z sierpnia 2026

Przed wgraniem nowej wersji uruchom w Supabase (SQL Editor → New query → Run)
zawartość pliku `migration-2026-08.sql`. Dodaje:

- `items.orig_name` — nazwa pozycji dokładnie tak, jak jest na paragonie
  (w `items.name` trzyma się nazwę wyświetlaną: tłumaczenie lub Twoją poprawkę),
- `sessions.tip_payers` — kto wyłożył pieniądze na napiwek (może być kilka osób).

Bez migracji aplikacja działa dalej, ale nie zapamięta oryginalnych nazw
ani płatników napiwku.

Co jeszcze się zmieniło:

- analiza AI zwraca też nazwę lokalu, kategorię i walutę paragonu —
  ustawiają się automatycznie, dopóki sam czegoś nie wybierzesz,
- przycisk „🔄 Spróbuj ponownie" po nieudanej analizie (bez wybierania zdjęcia od nowa,
  bez dublowania miniatury),
- napiwek dzieli się tak samo na ekranie paragonu i w rozliczeniu wyjazdu,
- „Zapłacono łącznie w PLN" wlicza napiwek do przeliczenia kursu,
- waluta rachunku podpisuje wszystkie kwoty (wcześniej w kilku miejscach było na sztywno „zł"),
- osobę usuwa się tylko przez ✕, a nie kliknięciem w imię.

## Zabezpieczenie dostępu (sierpień 2026)

Do tej pory polityki RLS `using (true)` pozwalały każdemu z publicznym kluczem anon
(jest w `config.js`) pobrać zawartość tabel `sessions`, `items`, `people`, `payments`,
`settlements` i `activity` — wszystkie wyjazdy w bazie, nie tylko własne, razem z imionami,
kwotami i numerami telefonów. Można też było wysłać `UPDATE` albo `DELETE` bez filtra.

Naprawa: cały odczyt i zapis idzie przez funkcje `SECURITY DEFINER` (tak jak istniejące
`get_group`), a tabele mają wyłączony dostęp dla anona. Model „link = dostęp" zostaje bez
zmian: kto zna UUID grupy albo paragonu, ten widzi i edytuje — kto nie zna, nie zobaczy nic.

Kolejność wdrożenia (JavaScript ma ścieżkę awaryjną, więc kolejność jest bezpieczna
w obie strony, ale tak jest najwygodniej):

1. `git push` — nowy `data.js` plus przerobione `app.js`, `group.js`, `migrate.html`.
2. Supabase → SQL Editor → uruchom `rls-hardening.sql` (zawiera też migrację kolumn).
3. Sprawdź konsolą w przeglądarce, że tabele zwracają zero wierszy — gotowy fragment
   jest w komentarzu na końcu tego skryptu.

Skrypt można uruchamiać wielokrotnie. Na końcu ma zakomentowany blok wycofania.

Efekt uboczny: Realtime przez `postgres_changes` respektuje RLS, więc po zamknięciu tabel
przestałby cokolwiek dostarczać. Zamiast tego klienci rozgłaszają zmiany kanałem broadcast,
a dane odświeżają się też przy powrocie do karty.

## Stopka z wersją

Na dole każdej strony jest szara linijka `ParagonSplit <numer wersji> ⓘ`. Dotknięcie jej
rozwija diagnostykę: numer wersji pliku, nazwę cache PWA, stan service workera oraz to,
czy baza działa już przez RPC i czy kolumny `items.orig_name` i `sessions.tip_payers` istnieją.

Dzięki temu od razu widać, czy przeglądarka pokazuje nową paczkę, czy starą z cache.

**Przy każdym deployu podbij `number` w `version.js`** (i cache `CACHE` w `sw.js`, jeśli
zmieniały się pliki statyczne). Bez tego stopka pokaże stary numer i nie będzie po niej widać,
że coś się zmieniło.

## DeepSeek jako zapasowe AI (tylko konta administratora)

1. Vercel → projekt → Settings → Environment Variables → dodaj `DEEPSEEK_API_KEY` (Production i Preview), typ Sensitive.
2. Redeploy. Klucza nie wklejaj do repo ani do plików w tym katalogu.
3. Na ekranie paragonu, po zalogowaniu kontem admina, jest wybór: automatycznie (Gemini, a gdy nie odpowiada — DeepSeek), tylko Gemini, tylko DeepSeek.

Opcjonalnie: `DEEPSEEK_EMAILS` (lista kont, domyślnie oba konta Marka), `DEEPSEEK_MODEL` (domyślnie `deepseek-flash`).

## Zabezpieczenia

`security-2026-12.sql` trzeba uruchomić w Supabase → SQL Editor. Wyłącza listowanie zdjęć paragonów (nazwy folderów to identyfikatory rachunków).
Testy podziału: `npm test`.
