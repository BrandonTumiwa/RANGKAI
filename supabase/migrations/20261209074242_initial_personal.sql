-- Draf migrasi 001 untuk ditinjau secara lokal.
-- Bergantung pada skema auth, auth.uid(), dan peran bawaan Supabase.
-- Profil dibuat saat penyiapan akun atau saat pengguna menyimpan nama pertamanya.

begin;

create type public.task_priority as enum ('low', 'medium', 'high');

create table public.profiles (
    id uuid primary key default auth.uid()
        references auth.users (id) on delete cascade,
    display_name text not null,
    constraint profiles_display_name_valid check (
        char_length(display_name) between 1 and 100
        and display_name ~ '[^[:space:]]'
    )
);

create table public.personal_tasks (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null default auth.uid()
        references public.profiles (id) on delete cascade,
    title text not null,
    duration_minutes integer not null,
    due_at timestamptz not null,
    priority public.task_priority not null default 'medium',
    created_at timestamptz not null default now(),
    constraint personal_tasks_title_valid check (
        char_length(title) between 1 and 200
        and title ~ '[^[:space:]]'
    ),
    constraint personal_tasks_duration_positive check (duration_minutes > 0),
    constraint personal_tasks_due_at_finite check (isfinite(due_at))
);

-- Urutan penjadwalan per pemilik mengikuti priority DESC, due_at ASC.
create index personal_tasks_owner_priority_due_idx
    on public.personal_tasks (owner_id, priority desc, due_at);

alter table public.profiles enable row level security;
alter table public.personal_tasks enable row level security;

revoke all on table public.profiles, public.personal_tasks
    from public, anon, authenticated;

grant select, insert (display_name), update (display_name)
    on table public.profiles to authenticated;

grant select, delete,
    insert (title, duration_minutes, due_at, priority),
    update (title, duration_minutes, due_at, priority)
    on table public.personal_tasks to authenticated;

create policy profiles_select_own
    on public.profiles for select to authenticated
    using (id = (select auth.uid()));

create policy profiles_insert_own
    on public.profiles for insert to authenticated
    with check (id = (select auth.uid()));

create policy profiles_update_own
    on public.profiles for update to authenticated
    using (id = (select auth.uid()))
    with check (id = (select auth.uid()));

create policy personal_tasks_select_own
    on public.personal_tasks for select to authenticated
    using (owner_id = (select auth.uid()));

create policy personal_tasks_insert_own
    on public.personal_tasks for insert to authenticated
    with check (owner_id = (select auth.uid()));

create policy personal_tasks_update_own
    on public.personal_tasks for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy personal_tasks_delete_own
    on public.personal_tasks for delete to authenticated
    using (owner_id = (select auth.uid()));

commit;
