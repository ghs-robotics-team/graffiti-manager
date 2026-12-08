-- Graffiti Build Season Manager: database schema + security
-- Run once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: everything uses "if not exists" / "or replace".

-- =====================================================================
-- 1. Who is on the team (the sign-in allowlist)
-- =====================================================================
-- Only emails listed here can see or change anything. Mentors manage this
-- list from the site's Settings tab. role: admin (site owner, always a
-- mentor), mentor, student.
create table if not exists public.team_members (
  email      text primary key check (email = lower(email)),
  name       text not null default '',
  role       text not null default 'student' check (role in ('admin','mentor','student')),
  user_id    uuid unique references auth.users(id) on delete set null,
  added_by   uuid,
  added_at   timestamptz not null default now(),
  last_seen  timestamptz
);
alter table public.team_members enable row level security;

-- =====================================================================
-- 2. All site data: one row per document, same shape the site already uses
--    (col = collection name, id = document id, data = the document's fields)
-- =====================================================================
create table if not exists public.docs (
  col        text not null,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (col, id)
);
create index if not exists docs_col_idx on public.docs (col);
alter table public.docs enable row level security;
alter table public.docs replica identity full;   -- realtime delete/update events carry the old row

-- =====================================================================
-- 3. Helper functions (security definer so they can read the allowlist)
-- =====================================================================
create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from team_members where user_id = auth.uid()
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from team_members where user_id = auth.uid())
$$;

create or replace function public.is_mentor() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from team_members where user_id = auth.uid() and role in ('admin','mentor'))
$$;

-- A student-permission toggle from Settings (config/settings.studentPerms),
-- falling back to the same defaults the site uses.
create or replace function public.perm(k text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select (data -> 'studentPerms' ->> k)::boolean from docs where col = 'config' and id = 'settings'),
    case k
      when 'studentsTrash'           then false
      when 'studentsEditEvents'      then true
      when 'studentsMarkOrdered'     then true
      when 'studentsEditOthers'      then true
      when 'studentsEditPastSeasons' then false
      when 'studentsEditSeason'      then false
      when 'studentsSeeFinance'      then true
      when 'studentsEditSponsors'    then true
      when 'studentsEditFinance'     then false
      else false end)
$$;

create or replace function public.current_season() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select data ->> 'currentSeason' from docs where col = 'config' and id = 'settings'),
    (select id from docs where col = 'seasons' order by (data ->> 'year')::int desc nulls last limit 1))
$$;

-- Called by the site right after sign-in: links this login to its allowlist row.
create or replace function public.claim_membership() returns json
language plpgsql security definer set search_path = public as $$
declare r team_members;
begin
  update team_members set user_id = auth.uid(), last_seen = now()
   where email = lower(auth.jwt() ->> 'email') and (user_id is null or user_id = auth.uid())
  returning * into r;
  if r is null then return null; end if;
  return json_build_object('email', r.email, 'name', r.name, 'role', r.role, 'user_id', r.user_id);
end $$;

-- =====================================================================
-- 4. The rules: what a student may change (mentors may change anything)
-- =====================================================================
create or replace function public.student_can_write(c text, old_d jsonb, new_d jsonb) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  me     text := auth.uid()::text;
  cur    text := current_season();
  s_old  text := old_d ->> 'season';
  s_new  text := new_d ->> 'season';
begin
  -- Settings, roster, the legacy-name map, the public team-forms list and
  -- who turned in which form are mentor-only.
  if c in ('config','people','people_private','legacy','public','formStatus') then return false; end if;

  if c = 'seasons'    and not perm('studentsEditSeason')   then return false; end if;
  if c = 'events'     and not perm('studentsEditEvents')   then return false; end if;
  if c = 'sponsors'   and not (perm('studentsSeeFinance') and perm('studentsEditSponsors')) then return false; end if;
  if c = 'budgetCats' and not perm('studentsEditFinance')  then return false; end if;
  if c = 'txns' then
    -- Expenses/income created automatically from a purchase or a sponsor follow
    -- the permission for that source; hand-entered ones need "edit budget".
    if coalesce(new_d ? 'purchaseId', false) or coalesce(old_d ? 'purchaseId', false) then
      if not perm('studentsMarkOrdered') then return false; end if;
    elsif coalesce(new_d ? 'sponsorId', false) or coalesce(old_d ? 'sponsorId', false) then
      if not (perm('studentsSeeFinance') and perm('studentsEditSponsors')) then return false; end if;
    elsif not perm('studentsEditFinance') then return false;
    end if;
  end if;

  -- Past seasons are read-only unless allowed.
  if not perm('studentsEditPastSeasons') and c <> 'seasons' then
    if (s_new is not null and s_new <> cur) or (s_old is not null and s_old <> cur) then return false; end if;
  end if;

  if old_d is not null then
    -- Other people's items.
    if not perm('studentsEditOthers') and coalesce(old_d ->> 'by', me) <> me then return false; end if;
    -- Moving to Trash.
    if coalesce((new_d ->> 'archived')::boolean, false) and not coalesce((old_d ->> 'archived')::boolean, false)
       and not perm('studentsTrash') then return false; end if;
  end if;

  -- Marking purchases On Order / Received.
  if c = 'purchases' and not perm('studentsMarkOrdered')
     and coalesce(new_d ->> 'status','tobuy') in ('ordered','received')
     and coalesce(new_d ->> 'status','') is distinct from coalesce(old_d ->> 'status','') then
    return false;
  end if;

  return true;
end $$;

-- Read rules
drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select to authenticated using (
  is_member() and (
    is_mentor()
    or (col not in ('people_private','txns','sponsors','budgetCats','formStatus'))
    or (col in ('txns','sponsors','budgetCats') and perm('studentsSeeFinance'))
    -- a person's own form checklist (matched by the email on their roster card)
    or (col = 'formStatus' and lower(data ->> 'email') = lower(auth.jwt() ->> 'email'))
  ));

-- The "public" collection (blank team forms) can be read without signing in,
-- for the forms.html page. Nothing else is visible to signed-out visitors.
drop policy if exists docs_public_read on public.docs;
create policy docs_public_read on public.docs for select to anon, authenticated using (col = 'public');

-- Write rules: members may insert/update; the student rules are checked by
-- the trigger below, which can see both the old and the new version.
drop policy if exists docs_insert on public.docs;
create policy docs_insert on public.docs for insert to authenticated with check (is_member());
drop policy if exists docs_update on public.docs;
create policy docs_update on public.docs for update to authenticated using (is_member()) with check (is_member());

create or replace function public.docs_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;            -- SQL editor / service role
  if is_mentor() then return new; end if;
  if not student_can_write(new.col, case when tg_op = 'UPDATE' then old.data else null end, new.data) then
    raise exception 'Students can''t change that' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs
  for each row execute function public.docs_guard();

-- Permanent delete: mentors only (everyone else only moves things to Trash).
drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated using (is_mentor());

-- Stamp who/when on every write.
create or replace function public.docs_stamp() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists docs_stamp on public.docs;
create trigger docs_stamp before insert or update on public.docs
  for each row execute function public.docs_stamp();

-- Merge-update (like the old site's doc.update): only the given fields change.
create or replace function public.doc_update(p_col text, p_id text, p_patch jsonb) returns void
language sql security invoker set search_path = public as $$
  update docs set data = data || p_patch where col = p_col and id = p_id
$$;

-- Team list rules: members can see the team; mentors manage it.
drop policy if exists team_read on public.team_members;
create policy team_read on public.team_members for select to authenticated using (is_member());
drop policy if exists team_write on public.team_members;
create policy team_write on public.team_members for all to authenticated
  using (is_mentor() and role <> 'admin')
  with check (is_mentor() and role <> 'admin');

-- =====================================================================
-- 4b. API access: only signed-in users can reach these tables at all
--     (works whether or not "grant API access to new tables" is on)
-- =====================================================================
revoke all on public.docs, public.team_members from anon;
grant select on public.docs to anon;   -- limited to col = 'public' by docs_public_read
grant select, insert, update, delete on public.docs, public.team_members to authenticated;
revoke execute on function public.claim_membership(), public.doc_update(text, text, jsonb) from public, anon;
grant execute on function public.claim_membership(), public.doc_update(text, text, jsonb) to authenticated;

-- =====================================================================
-- 5. Live updates (so everyone sees changes without refreshing)
-- =====================================================================
do $$ begin
  begin alter publication supabase_realtime add table public.docs; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.team_members; exception when duplicate_object then null; end;
end $$;

-- =====================================================================
-- 6. Photos: private bucket, team members only
-- =====================================================================
insert into storage.buckets (id, name, public) values ('photos', 'photos', false)
  on conflict (id) do nothing;

drop policy if exists photos_read on storage.objects;
create policy photos_read on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_member());
drop policy if exists photos_upload on storage.objects;
create policy photos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.is_member());
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_mentor());

-- =====================================================================
-- 7. First admin. CHANGE THE EMAIL to the address you will sign in with.
-- =====================================================================
insert into public.team_members (email, name, role)
values (lower('REPLACE_WITH_DANNY_EMAIL'), 'Danny Blau', 'admin')
on conflict (email) do update set role = 'admin';
