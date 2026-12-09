begin;

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
set local search_path = public, extensions;

create type public.calendar_slot_kind as enum ('fixed_agenda');

create table public.calendar_slots (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null default auth.uid()
        references public.profiles (id) on delete cascade,
    kind public.calendar_slot_kind not null default 'fixed_agenda',
    title text not null,
    starts_at timestamptz not null,
    ends_at timestamptz not null,
    constraint calendar_slots_title_valid check (
        char_length(title) between 1 and 200
        and title ~ '[^[:space:]]'
    ),
    constraint calendar_slots_time_valid check (
        isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at
    ),
    -- All committed slot kinds share the same conflict rule for each owner.
    constraint calendar_slots_no_overlap exclude using gist (
        owner_id with =,
        (tstzrange(starts_at, ends_at, '[)')) with &&
    )
);

create index calendar_slots_owner_start_idx
    on public.calendar_slots (owner_id, starts_at, id);

alter table public.calendar_slots enable row level security;

revoke all on table public.calendar_slots from public, anon, authenticated;
grant select, insert (title, starts_at, ends_at)
    on table public.calendar_slots to authenticated;

create policy calendar_slots_select_own
    on public.calendar_slots for select to authenticated
    using (owner_id = (select auth.uid()));

-- Later task and team slots can add kinds and references using this same table.
create policy calendar_slots_insert_own_fixed_agenda
    on public.calendar_slots for insert to authenticated
    with check (owner_id = (select auth.uid()) and kind = 'fixed_agenda');

commit;
