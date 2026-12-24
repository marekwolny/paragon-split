-- ParagonSplit — uszczelnienie zdjęć i walut (grudzień 2026)
--
-- PROBLEM 1: każdy z publicznym kluczem mógł wylistować bucket `receipts`. Nazwy folderów
-- to UUID-y rachunków, więc lista zdjęć dawała dostęp do samych rachunków i omijała
-- model „link = dostęp" z rls-hardening.sql.
-- PROBLEM 2: waluta przyjmowała dowolny tekst, który trafiał potem do HTML-a.
--
-- Uruchom w Supabase → SQL Editor. Można wielokrotnie. Wymaga rls-hardening.sql.
-- Zdjęcia nadal otwierają się z linku (bucket zostaje publiczny), znika tylko listowanie.

-- ============================================================
-- 1. ZDJĘCIA PARAGONÓW
-- ============================================================

-- zdejmij wszystkie dotychczasowe polityki dotyczące tego bucketu (nazwy mogły być dowolne)
-- oraz polityki „wszystko wolno"
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') || ' ' || coalesce(with_check, '') like '%receipts%'
           or coalesce(qual, with_check) = 'true')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create or replace function session_exists(sid text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from sessions where id::text = sid);
$$;
grant execute on function session_exists(text) to anon, authenticated;

-- wgrywać można tylko do folderu istniejącego rachunku; bez select, update i delete
create policy "receipts: wgrywanie do istniejacego rachunku" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'receipts' and public.session_exists((storage.foldername(name))[1]));

update storage.buckets
set file_size_limit = 5242880, allowed_mime_types = array['image/jpeg']
where id = 'receipts';

-- ============================================================
-- 2. WALUTY
-- ============================================================
-- not valid: nie sprawdza starych wierszy, tylko nowe zapisy

alter table sessions drop constraint if exists sessions_currency_code;
alter table sessions add constraint sessions_currency_code check (currency ~ '^[A-Z]{3}$') not valid;
alter table settlements drop constraint if exists settlements_currency_code;
alter table settlements add constraint settlements_currency_code check (currency ~ '^[A-Z]{3}$') not valid;

-- ============================================================
-- 3. SPRAWDZENIE — ma zwrócić tylko politykę „receipts: wgrywanie…"
-- ============================================================
select policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'storage' and tablename = 'objects';
