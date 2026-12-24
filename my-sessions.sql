-- ParagonSplit — lista „Twoje rachunki" dla osoby, która je utworzyła
--
-- Uruchom w Supabase → SQL Editor. Można wielokrotnie. Wymaga rls-hardening.sql.
-- Bez tego skryptu lista też działa, ale tylko na urządzeniu, na którym powstał rachunek.
--
-- Rachunki sprzed uruchomienia nie mają zapisanego twórcy, więc się tu nie pojawią.

alter table sessions add column if not exists owner uuid references auth.users(id) on delete set null;
create index if not exists sessions_owner_idx on sessions (owner) where owner is not null;

-- to samo co w rls-hardening.sql + zapis twórcy (null, gdy ktoś nie jest zalogowany)
create or replace function create_session(gid uuid, p_name text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r sessions;
begin
  insert into sessions (group_id, name, owner)
  values (gid, coalesce(nullif(trim(coalesce(p_name, '')), ''), 'Rachunek'), auth.uid())
  returning * into r;
  return row_to_json(r);
end $$;

-- własne rachunki spoza grup — tylko dla zalogowanego twórcy
create or replace function list_my_sessions()
returns json
language sql
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select json_agg(x order by x.created_at desc) from (
      select id, name, created_at from sessions
      where auth.uid() is not null and owner = auth.uid() and group_id is null
      order by created_at desc
      limit 50
    ) x
  ), '[]'::json);
$$;

grant execute on function create_session(uuid, text) to anon, authenticated;
grant execute on function list_my_sessions() to anon, authenticated;
