-- Run once in a dedicated Supabase project's SQL Editor. Keep kittens_private
-- outside the Data API's exposed schemas. Re-running preserves existing saves.
begin;
create schema if not exists kittens_private;
revoke all on schema kittens_private from public, anon, authenticated;
grant usage on schema kittens_private to authenticated;

create table if not exists kittens_private.slots (
  owner_id uuid not null references auth.users(id) on delete cascade,
  slot integer not null check (slot between 1 and 3),
  label text not null check (char_length(btrim(label)) > 0 and char_length(label) <= 40),
  archived boolean not null default false,
  revision integer not null default 1 check (revision > 0),
  latest integer not null default 1 check (latest > 0),
  primary key (owner_id, slot)
);
create table if not exists kittens_private.versions (
  owner_id uuid not null,
  slot integer not null,
  version integer not null check (version > 0),
  saved_at timestamptz not null default now(),
  year bigint not null,
  day integer not null,
  payload text not null check (octet_length(payload) between 1 and 2097152
    and payload ~ '^[A-Za-z0-9+/]+=*$'),
  checksum bytea not null,
  primary key (owner_id, slot, version),
  foreign key (owner_id, slot) references kittens_private.slots on delete cascade
);
alter table kittens_private.slots enable row level security;
alter table kittens_private.versions enable row level security;
drop policy if exists own_slots on kittens_private.slots;
create policy own_slots on kittens_private.slots to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
drop policy if exists own_versions on kittens_private.versions;
create policy own_versions on kittens_private.versions to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);

revoke all on kittens_private.slots, kittens_private.versions from public, anon, authenticated;
grant select, insert, update on kittens_private.slots to authenticated;
grant select, insert, delete on kittens_private.versions to authenticated;

-- The list never transfers the save itself. Specify a slot for its history.
create or replace function public.kg_saves(p_slot integer default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by r.slot, r.version desc), '[]'::jsonb)
  from (
    select s.slot, s.label, s.archived, s.revision, v.version, v.saved_at,
      v.year, v.day, octet_length(v.payload) as bytes
    from kittens_private.slots s join kittens_private.versions v using (owner_id, slot)
    where s.owner_id = (select auth.uid()) and
      case when p_slot is null then v.version = s.latest else s.slot = p_slot end
  ) r;
$$;

-- Only one concurrent writer can advance a given revision. Creating a slot
-- requires revision zero. A failed insert rolls back the slot update too.
create or replace function public.kg_push(p_slot integer, p_revision integer,
  p_label text, p_save text, p_year bigint, p_day integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  player uuid := auth.uid();
  v integer;
begin
  if p_revision = 0 then
    insert into kittens_private.slots(owner_id, slot, label)
      values (player, p_slot, btrim(p_label))
      on conflict do nothing returning latest into v;
  else
    update kittens_private.slots set latest = latest + 1, revision = revision + 1
      where owner_id = player and slot = p_slot and revision = p_revision and not archived
      returning latest into v;
  end if;
  if v is null then raise sqlstate 'PT409' using message = 'Cloud slot changed'; end if;
  insert into kittens_private.versions(owner_id, slot, version, payload, checksum, year, day)
    values (player, p_slot, v, p_save, sha256(convert_to(p_save,'UTF8')), p_year, p_day);
  delete from kittens_private.versions where owner_id = player and slot = p_slot and version <= v - 10;
  return public.kg_saves();
end;
$$;

create or replace function public.kg_edit(p_slot integer, p_revision integer,
  p_label text, p_archived boolean)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  update kittens_private.slots set label = btrim(p_label), archived = p_archived, revision = revision + 1
    where owner_id = auth.uid() and slot = p_slot and revision = p_revision;
  if not found then raise sqlstate 'PT409' using message = 'Cloud slot changed'; end if;
  return public.kg_saves();
end;
$$;

create or replace function public.kg_load(p_slot integer, p_revision integer, p_version integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('save', v.payload, 'checksum', encode(v.checksum, 'hex'))
  from kittens_private.slots s join kittens_private.versions v using (owner_id,slot)
  where s.owner_id = (select auth.uid()) and s.slot = p_slot and s.revision = p_revision
    and v.version = p_version;
$$;

revoke all on function public.kg_saves(integer), public.kg_load(integer,integer,integer),
  public.kg_push(integer,integer,text,text,bigint,integer), public.kg_edit(integer,integer,text,boolean)
  from public, anon;
grant execute on function public.kg_saves(integer), public.kg_load(integer,integer,integer),
  public.kg_push(integer,integer,text,text,bigint,integer), public.kg_edit(integer,integer,text,boolean)
  to authenticated;
notify pgrst, 'reload schema';
commit;
