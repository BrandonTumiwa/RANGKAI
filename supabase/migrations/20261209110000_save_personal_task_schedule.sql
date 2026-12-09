begin;

alter type public.calendar_slot_kind add value 'personal_task';

alter table public.calendar_slots
    add column personal_task_id uuid references public.personal_tasks (id) on delete cascade,
    add constraint calendar_slots_personal_task_link check (
        (kind::text = 'personal_task') = (personal_task_id is not null)
    );

create index calendar_slots_personal_task_idx
    on public.calendar_slots (personal_task_id)
    where personal_task_id is not null;

create function public.protect_scheduled_personal_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if exists (
        select 1
        from public.calendar_slots
        where personal_task_id = old.id
    ) then
        raise sqlstate 'PT409' using message =
            'Tugas ini sudah dijadwalkan. Durasi, tenggat, dan jumlah sesi tidak dapat diubah selama jadwalnya masih tersimpan.';
    end if;

    return new;
end;
$$;

revoke all on function public.protect_scheduled_personal_task() from public, anon, authenticated;

create trigger protect_scheduled_personal_task
before update of duration_minutes, due_at, session_count on public.personal_tasks
for each row
when (
    old.duration_minutes is distinct from new.duration_minutes
    or old.due_at is distinct from new.due_at
    or old.session_count is distinct from new.session_count
)
execute function public.protect_scheduled_personal_task();


create function public.save_personal_task_schedule(p_task_id uuid, p_slots jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    task public.personal_tasks%rowtype;
    requested jsonb;
    existing jsonb;
    distinct_days integer;
    valid_slots boolean;
    first_start timestamptz;
begin
    -- The task row serializes saves for this task and protects its scheduling fields.
    select * into task
    from public.personal_tasks
    where id = p_task_id and owner_id = (select auth.uid())
    for update;

    if not found then
        raise sqlstate 'PT404' using message = 'task_not_found';
    end if;

    if jsonb_typeof(p_slots) is distinct from 'array' then
        raise sqlstate 'PT422' using message = 'schedule_invalid';
    end if;

    select
        jsonb_agg(jsonb_build_array(s.starts_at, s.ends_at) order by s.starts_at, s.ends_at),
        count(distinct (s.starts_at at time zone 'Asia/Jakarta')::date),
        bool_and(case
            when s.starts_at is null or s.ends_at is null
              or not isfinite(s.starts_at) or not isfinite(s.ends_at) then false
            else
                s.ends_at - s.starts_at = task.duration_minutes * interval '1 minute'
                and (task.due_at is null or s.ends_at <= task.due_at)
                and (
                    task.session_count = 1 or
                    (s.ends_at at time zone 'Asia/Jakarta') <=
                        date_trunc('day', s.starts_at at time zone 'Asia/Jakarta') + interval '1 day'
                )
        end),
        min(s.starts_at)
    into requested, distinct_days, valid_slots, first_start
    from jsonb_to_recordset(p_slots) as s(starts_at timestamptz, ends_at timestamptz);

    select jsonb_agg(jsonb_build_array(starts_at, ends_at) order by starts_at, ends_at)
    into existing
    from public.calendar_slots
    where personal_task_id = task.id and owner_id = task.owner_id;

    if existing is not null then
        if existing = requested then
            return jsonb_build_object(
                'already_saved', true, 'starts_at', first_start,
                'session_count', jsonb_array_length(existing)
            );
        end if;
        raise sqlstate 'PT409' using message = 'task_already_scheduled';
    end if;

    if jsonb_array_length(p_slots) <> task.session_count
       or distinct_days <> task.session_count
       or valid_slots is distinct from true then
        raise sqlstate 'PT422' using message = 'schedule_invalid';
    end if;

    -- The existing exclusion constraint checks the latest calendar occupancy,
    -- including concurrent agenda writes. A conflict rolls back the entire insert.
    insert into public.calendar_slots (owner_id, kind, personal_task_id, title, starts_at, ends_at)
    select task.owner_id, 'personal_task', task.id, task.title, s.starts_at, s.ends_at
    from jsonb_to_recordset(p_slots) as s(starts_at timestamptz, ends_at timestamptz)
    order by s.starts_at, s.ends_at;

    -- Make a concurrent edit with an older transaction snapshot retry.
    update public.personal_tasks
    set session_count = task.session_count
    where id = task.id;

    return jsonb_build_object(
        'already_saved', false, 'starts_at', first_start, 'session_count', task.session_count
    );
end;
$$;

revoke all on function public.save_personal_task_schedule(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_personal_task_schedule(uuid, jsonb) to authenticated;

commit;
