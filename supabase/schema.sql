-- people-memory cloud database (Supabase / Postgres)
-- Paste this whole file into Supabase → SQL Editor → Run. Running it again is safe.
--
-- How privacy works: every row has a user_id, and Row Level Security (RLS) makes
-- Postgres itself refuse to show or change rows that aren't yours, so even a bug in
-- the web page can't leak someone else's notes.
--
-- How "free forever" works: the Supabase free plan never bills; at its limits it just
-- stops. On top of that, app_limits below makes the app refuse politely long before
-- those limits: a maximum number of accounts, notes per person and characters per note.

-------------------------------------------------------------------------------
-- Limits (change the numbers here, e.g.  update app_limits set max_users = 50;)
-------------------------------------------------------------------------------
create table if not exists public.app_limits (
  id                  int  primary key default 1 check (id = 1),  -- only ever one row
  max_users           int  not null default 25,
  max_people_per_user int  not null default 2000,
  max_notes_per_user  int  not null default 10000,
  max_note_chars      int  not null default 2000
);
insert into public.app_limits (id) values (1) on conflict (id) do nothing;
alter table public.app_limits enable row level security;   -- no policies = no client access

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------
create table if not exists public.people (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);
-- One "Sarah" per user, ignoring upper/lower case.
create unique index if not exists people_user_name_idx on public.people (user_id, lower(name));

create table if not exists public.notes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  person_id  bigint not null references public.people (id) on delete cascade,
  text       text not null check (char_length(text) >= 1),
  created_at timestamptz not null default now()
);
create index if not exists notes_person_idx on public.notes (person_id, created_at desc);
create index if not exists notes_user_idx   on public.notes (user_id);

-------------------------------------------------------------------------------
-- Row Level Security: you only ever see and change your own rows
-------------------------------------------------------------------------------
alter table public.people enable row level security;
alter table public.notes  enable row level security;

drop policy if exists "own people" on public.people;
create policy "own people" on public.people for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "own notes" on public.notes;
create policy "own notes" on public.notes for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.people p
                where p.id = person_id and p.user_id = (select auth.uid()))
  );

-------------------------------------------------------------------------------
-- Caps (these run inside the database, so nobody can skip them)
-------------------------------------------------------------------------------
-- Refuse new sign-ups once max_users accounts exist.
create or replace function public.enforce_user_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from auth.users) >= (select max_users from public.app_limits where id = 1) then
    raise exception 'people-memory is full right now (it runs on a free plan). Sign-ups are closed.';
  end if;
  return new;
end $$;
drop trigger if exists people_memory_user_cap on auth.users;
create trigger people_memory_user_cap before insert on auth.users
  for each row execute function public.enforce_user_cap();

create or replace function public.enforce_people_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.people where user_id = new.user_id)
     >= (select max_people_per_user from public.app_limits where id = 1) then
    raise exception 'You have reached the free limit for the number of people.';
  end if;
  return new;
end $$;
drop trigger if exists people_cap on public.people;
create trigger people_cap before insert on public.people
  for each row execute function public.enforce_people_cap();

create or replace function public.enforce_note_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lim public.app_limits;
begin
  select * into lim from public.app_limits where id = 1;
  if char_length(new.text) > lim.max_note_chars then
    raise exception 'Notes can be at most % characters.', lim.max_note_chars;
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.notes where user_id = new.user_id)
     >= lim.max_notes_per_user then
    raise exception 'You have reached the free limit for the number of notes.';
  end if;
  return new;
end $$;
drop trigger if exists notes_cap on public.notes;
create trigger notes_cap before insert or update on public.notes
  for each row execute function public.enforce_note_cap();

-- When a person's last note is deleted, remove the person too.
create or replace function public.cleanup_empty_person() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.people p
   where p.id = old.person_id
     and not exists (select 1 from public.notes n where n.person_id = old.person_id);
  return null;
end $$;
drop trigger if exists notes_cleanup on public.notes;
create trigger notes_cleanup after delete on public.notes
  for each row execute function public.cleanup_empty_person();

-------------------------------------------------------------------------------
-- Functions the web app and the MCP server call (they run as YOU, so RLS applies)
-------------------------------------------------------------------------------
-- List people with note counts (security_invoker = RLS of the caller applies).
create or replace view public.people_summary with (security_invoker = true) as
  select p.id, p.name, count(n.id)::int as note_count, max(n.created_at) as last_seen
    from public.people p
    left join public.notes n on n.person_id = p.id
   group by p.id, p.name;

-- Search names AND note text. Empty search = everyone, most recent first.
create or replace function public.search_people(q text default '')
returns setof public.people_summary
language sql stable security invoker set search_path = '' as $$
  select s.* from public.people_summary s
   where coalesce(q, '') = ''
      or s.name ilike '%' || q || '%'
      or exists (select 1 from public.notes n where n.person_id = s.id and n.text ilike '%' || q || '%')
   order by s.last_seen desc nulls last;
$$;

-- Save a note under a name, creating the person if new. Returns the person's id.
create or replace function public.add_note(p_name text, p_text text)
returns bigint
language plpgsql security invoker set search_path = '' as $$
declare pid bigint;
begin
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_text), '') = '' then
    raise exception 'A note needs both a name and some text.';
  end if;
  select id into pid from public.people
   where user_id = auth.uid() and lower(name) = lower(trim(p_name));
  if pid is null then
    insert into public.people (name) values (trim(p_name)) returning id into pid;
  end if;
  insert into public.notes (person_id, text) values (pid, trim(p_text));
  return pid;
end $$;

-- Only signed-in users may call these.
revoke all on function public.search_people(text) from public, anon;
revoke all on function public.add_note(text, text) from public, anon;
grant execute on function public.search_people(text) to authenticated;
grant execute on function public.add_note(text, text) to authenticated;
revoke all on public.people_summary from anon;
grant select on public.people_summary to authenticated;
