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
-- deleted_at: "soft delete". Deleting only stamps the time, so Undo can bring it back.
-- Things stay in the trash for 7 days, then add_note() clears them out for good.
create table if not exists public.people (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 80),
  affiliation text not null default '' check (char_length(affiliation) <= 200),  -- e.g. "PDS, UCSF"
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
-- One "Sarah" per user, ignoring upper/lower case.
create unique index if not exists people_user_name_idx on public.people (user_id, lower(name));

create table if not exists public.notes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  person_id  bigint not null references public.people (id) on delete cascade,
  text       text not null check (char_length(text) >= 1),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
-- If the tables already existed from an older version of this file, add the new columns.
alter table public.people add column if not exists affiliation text not null default ''
  check (char_length(affiliation) <= 200);
alter table public.people add column if not exists deleted_at timestamptz;
alter table public.notes  add column if not exists deleted_at timestamptz;

create index if not exists notes_person_idx on public.notes (person_id, created_at desc);
create index if not exists notes_user_idx   on public.notes (user_id);

-- Auto-filing: notes the app wasn't sure how to file wait here ("needs clarifying")
-- until you say who they're about. Nothing is guessed, so nothing lands on the wrong person.
alter table public.app_limits add column if not exists max_pending_per_user int not null default 500;
create table if not exists public.pending_notes (
  id                bigint generated always as identity primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text              text not null check (char_length(text) between 1 and 2000),
  guess_name        text check (char_length(guess_name) <= 80),        -- "Sarah"
  guess_affiliation text check (char_length(guess_affiliation) <= 200),
  candidate_ids     bigint[] not null default '{}' check (cardinality(candidate_ids) <= 20),
  question          text check (char_length(question) <= 300),         -- what the red flag asks
  clues             text not null default '' check (char_length(clues) <= 600),  -- your answers so far
  created_at        timestamptz not null default now()
);
create index if not exists pending_user_idx on public.pending_notes (user_id, created_at);

-------------------------------------------------------------------------------
-- Row Level Security: you only ever see and change your own rows
-------------------------------------------------------------------------------
alter table public.people enable row level security;
alter table public.notes  enable row level security;
alter table public.pending_notes enable row level security;

-- Signed-in users may use the tables (RLS still limits them to their own rows);
-- logged-out visitors ("anon") get nothing.
revoke all on public.people, public.notes, public.pending_notes, public.app_limits from anon;
grant select, insert, update, delete on public.people, public.notes, public.pending_notes to authenticated;

drop policy if exists "own pending notes" on public.pending_notes;
create policy "own pending notes" on public.pending_notes for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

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

create or replace function public.enforce_pending_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.pending_notes where user_id = new.user_id)
     >= (select max_pending_per_user from public.app_limits where id = 1) then
    raise exception 'Too many notes are waiting to be clarified. Sort some out first.';
  end if;
  return new;
end $$;
drop trigger if exists pending_cap on public.pending_notes;
create trigger pending_cap before insert on public.pending_notes
  for each row execute function public.enforce_pending_cap();

-- The cap functions only run as triggers; nobody should call them through the API.
-- (Postgres checks this permission when a trigger is created, not each time it fires.)
revoke execute on function public.enforce_user_cap()    from public, anon, authenticated;
revoke execute on function public.enforce_people_cap()  from public, anon, authenticated;
revoke execute on function public.enforce_note_cap()    from public, anon, authenticated;
revoke execute on function public.enforce_pending_cap() from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Functions the web app and the MCP server call (they run as YOU, so RLS applies)
-------------------------------------------------------------------------------
drop function if exists public.search_people(text);
drop function if exists public.search_people(text, text);
drop function if exists public.add_note(text, text);
drop function if exists public.add_note(text, text, text);
drop view if exists public.people_summary;

-- People that aren't in the trash, with how many (non-trashed) notes they have.
create view public.people_summary with (security_invoker = true) as
  select p.id, p.name, p.affiliation,
         count(n.id)::int as note_count,
         coalesce(max(n.created_at), p.created_at) as last_seen
    from public.people p
    left join public.notes n on n.person_id = p.id and n.deleted_at is null
   where p.deleted_at is null
   group by p.id, p.name, p.affiliation, p.created_at;

-- Search. field = 'all' (name, affiliation and note text), 'name' or 'affiliation'.
-- Empty search = everyone, most recently seen first.
create function public.search_people(q text default '', field text default 'all')
returns setof public.people_summary
language sql stable security invoker set search_path = '' as $$
  select s.* from public.people_summary s
   where coalesce(q, '') = ''
      or (field in ('all', 'name')        and s.name ilike '%' || q || '%')
      or (field in ('all', 'affiliation') and s.affiliation ilike '%' || q || '%')
      or (field = 'all' and exists (select 1 from public.notes n
                                     where n.person_id = s.id and n.deleted_at is null
                                       and n.text ilike '%' || q || '%'))
   order by s.last_seen desc;
$$;

-- Save a note under a name (creating the person if new) and optionally add an affiliation.
-- Returns {"person_id": .., "note_id": .., "affiliation_before": ..} so the app can Undo it.
create function public.add_note(p_name text, p_text text, p_affiliation text default null)
returns json
language plpgsql security invoker set search_path = '' as $$
declare
  pid bigint; nid bigint; old_aff text; new_aff text; was_deleted timestamptz;
  new_person boolean := false;
  aff text := nullif(trim(coalesce(p_affiliation, '')), '');
begin
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_text), '') = '' then
    raise exception 'A note needs both a name and some text.';
  end if;

  -- Empty the trash: anything deleted more than 7 days ago is removed for good.
  delete from public.notes  where user_id = auth.uid() and deleted_at < now() - interval '7 days';
  delete from public.people where user_id = auth.uid() and deleted_at < now() - interval '7 days';

  select id, affiliation, deleted_at into pid, old_aff, was_deleted from public.people
   where user_id = auth.uid() and lower(name) = lower(trim(p_name));
  if pid is not null and was_deleted is not null then
    -- That person is in the trash: start them fresh instead of bringing old notes back.
    delete from public.people where id = pid;
    pid := null;
  end if;
  if pid is null then
    insert into public.people (name, affiliation) values (trim(p_name), coalesce(aff, ''))
      returning id into pid;
    old_aff := '';
    new_person := true;
  elsif aff is not null and position(lower(aff) in lower(old_aff)) = 0 then
    -- Add the new affiliation to what we already know: "PDS" + "UCSF" -> "PDS, UCSF"
    new_aff := case when old_aff = '' then aff else old_aff || ', ' || aff end;
    update public.people set affiliation = left(new_aff, 200) where id = pid;
  end if;

  insert into public.notes (person_id, text) values (pid, trim(p_text)) returning id into nid;
  return json_build_object('person_id', pid, 'note_id', nid, 'affiliation_before', old_aff,
                           'new_person', new_person);
end $$;

-- Save a note under a person you picked by id (auto-filing knows WHICH Sarah, not just "Sarah").
-- Same reply as add_note, so Undo works the same way.
drop function if exists public.add_note_to(bigint, text, text);
create function public.add_note_to(p_person_id bigint, p_text text, p_affiliation text default null)
returns json
language plpgsql security invoker set search_path = '' as $$
declare
  nid bigint; old_aff text;
  aff text := nullif(trim(coalesce(p_affiliation, '')), '');
begin
  if coalesce(trim(p_text), '') = '' then raise exception 'The note is empty.'; end if;
  select affiliation into old_aff from public.people
   where id = p_person_id and deleted_at is null;       -- RLS: only finds YOUR people
  if not found then raise exception 'That person no longer exists.'; end if;
  if aff is not null and position(lower(aff) in lower(old_aff)) = 0 then
    update public.people
       set affiliation = left(case when old_aff = '' then aff else old_aff || ', ' || aff end, 200)
     where id = p_person_id;
  end if;
  insert into public.notes (person_id, text) values (p_person_id, trim(p_text)) returning id into nid;
  return json_build_object('person_id', p_person_id, 'note_id', nid,
                           'affiliation_before', old_aff, 'new_person', false);
end $$;

-- Answer a red flag: file a waiting note under an existing person (p_person_id),
-- or under a new person (p_new_name). Both steps happen together or not at all.
drop function if exists public.file_pending_note(bigint, bigint, text);
create function public.file_pending_note(p_pending_id bigint, p_person_id bigint default null,
                                         p_new_name text default null)
returns json
language plpgsql security invoker set search_path = '' as $$
declare
  pend public.pending_notes; result json;
  new_name text := nullif(trim(coalesce(p_new_name, '')), '');
begin
  select * into pend from public.pending_notes where id = p_pending_id;
  if not found then raise exception 'That note was already filed.'; end if;
  if p_person_id is not null then
    result := public.add_note_to(p_person_id, pend.text, pend.guess_affiliation);
  elsif new_name is not null then
    -- add_note would quietly merge into an existing person with this exact name: refuse instead.
    if exists (select 1 from public.people where lower(name) = lower(new_name) and deleted_at is null) then
      raise exception 'You already have someone called %. Add a last name to tell them apart.', new_name;
    end if;
    result := public.add_note(new_name, pend.text, pend.guess_affiliation);
  else
    raise exception 'Pick a person or type a new name.';
  end if;
  delete from public.pending_notes where id = p_pending_id;
  return result;
end $$;

-- Only signed-in users may call these.
revoke all on function public.search_people(text, text) from public, anon;
revoke all on function public.add_note(text, text, text) from public, anon;
revoke all on function public.add_note_to(bigint, text, text) from public, anon;
revoke all on function public.file_pending_note(bigint, bigint, text) from public, anon;
grant execute on function public.search_people(text, text) to authenticated;
grant execute on function public.add_note(text, text, text) to authenticated;
grant execute on function public.add_note_to(bigint, text, text) to authenticated;
grant execute on function public.file_pending_note(bigint, bigint, text) to authenticated;
revoke all on public.people_summary from anon;
grant select on public.people_summary to authenticated;

-- Remove the v5-draft trigger that hard-deleted empty people (soft delete replaces it).
drop trigger if exists notes_cleanup on public.notes;
drop function if exists public.cleanup_empty_person();
