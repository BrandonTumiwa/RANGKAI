begin;

-- Validate only the proposed slots. Saved slots keep their instants when the
-- active zone changes, and still reserve the local dates they start on.
create function public.validate_personal_task_sessions(
    p_task public.personal_tasks, p_slots jsonb, p_time_zone text, p_excluded_session uuid
)
returns void
language plpgsql
set search_path = ''
as $$
begin
    if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_time_zone) then
        raise sqlstate 'PT422' using message = 'invalid_time_zone';
    end if;

    if exists (
        select 1 from jsonb_to_recordset(p_slots) as proposed(starts_at timestamptz, ends_at timestamptz)
        where case
            when proposed.starts_at is null or proposed.ends_at is null
                 or not isfinite(proposed.starts_at) or not isfinite(proposed.ends_at) then true
            else proposed.ends_at - proposed.starts_at <> p_task.duration_minutes * interval '1 minute'
                 or (p_task.due_at is not null and proposed.ends_at > p_task.due_at)
        end
    ) then
        raise sqlstate 'PT422' using message = 'schedule_invalid';
    end if;

    if p_task.session_count > 1 and exists (
        with proposed as (
            select (s.starts_at at time zone p_time_zone)::date as session_day,
                   s.ends_at at time zone p_time_zone as local_end
            from jsonb_to_recordset(p_slots) as s(starts_at timestamptz, ends_at timestamptz)
        )
        select 1 from proposed
        where local_end > session_day + interval '1 day'
           or exists (
               select 1 from public.calendar_slots as saved
               where saved.owner_id = p_task.owner_id and saved.personal_task_id = p_task.id
                 and saved.id is distinct from p_excluded_session
                 and (saved.starts_at at time zone p_time_zone)::date = proposed.session_day
           )
        union all
        select 1 from proposed group by session_day having count(*) > 1
    ) then
        raise sqlstate 'PT422' using message = 'session_date_conflict';
    end if;
end;
$$;

revoke all on function public.validate_personal_task_sessions(public.personal_tasks, jsonb, text, uuid)
    from public, anon, authenticated;

create or replace function public.save_personal_task_schedule(
    p_task_id uuid, p_slots jsonb, p_time_zone text default 'Asia/Jakarta'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    task public.personal_tasks%rowtype;
    requested jsonb;
    requested_count integer;
    unique_count integer;
    existing jsonb;
    existing_count integer;
    first_start timestamptz;
begin
    select * into task from public.personal_tasks
    where id = p_task_id and owner_id = (select auth.uid()) for update;
    if not found then
        raise sqlstate 'PT404' using message = 'task_not_found';
    end if;

    if jsonb_typeof(p_slots) is distinct from 'array' then
        raise sqlstate 'PT422' using message = 'schedule_invalid';
    end if;
    requested_count := jsonb_array_length(p_slots);
    select jsonb_agg(jsonb_build_array(s.starts_at, s.ends_at)),
           count(distinct (s.starts_at, s.ends_at)), min(s.starts_at)
    into requested, unique_count, first_start
    from jsonb_to_recordset(p_slots) as s(starts_at timestamptz, ends_at timestamptz);
    if requested_count = 0 or requested_count <> unique_count then
        raise sqlstate 'PT422' using message = 'schedule_invalid';
    end if;

    select coalesce(jsonb_agg(jsonb_build_array(starts_at, ends_at)), '[]'::jsonb), count(*)
    into existing, existing_count from public.calendar_slots
    where personal_task_id = task.id and owner_id = task.owner_id;

    -- Rows are arrays of two timestamps. Match each complete interval, not the
    -- individual timestamps in it. A successful request can safely be resent.
    if not exists (
        select 1 from jsonb_array_elements(requested) as requested_slots(slot)
        where not exists (select 1 from jsonb_array_elements(existing) as saved_slots(slot)
                          where saved_slots.slot = requested_slots.slot)
    ) then
        return jsonb_build_object('already_saved', true, 'starts_at', first_start, 'session_count', existing_count);
    end if;
    if existing_count >= task.session_count then
        raise sqlstate 'PT409' using message = 'task_already_scheduled';
    end if;
    if requested_count <> task.session_count - existing_count then
        if existing_count = 0 then
            raise sqlstate 'PT422' using message = 'schedule_invalid';
        end if;
        raise sqlstate 'PT409' using message = 'session_count_changed';
    end if;

    perform public.validate_personal_task_sessions(task, p_slots, p_time_zone, null);
    insert into public.calendar_slots (owner_id, kind, personal_task_id, title, starts_at, ends_at)
    select task.owner_id, 'personal_task', task.id, task.title, s.starts_at, s.ends_at
    from jsonb_to_recordset(p_slots) as s(starts_at timestamptz, ends_at timestamptz)
    order by s.starts_at, s.ends_at;

    -- Force older transaction snapshots to retry after any schedule mutation.
    update public.personal_tasks set session_count = task.session_count where id = task.id;
    return jsonb_build_object('already_saved', false, 'starts_at', first_start, 'session_count', task.session_count);
end;
$$;

create function public.change_personal_task_session(
    p_task_id uuid, p_session_id uuid, p_current jsonb, p_replacement jsonb, p_time_zone text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    task public.personal_tasks%rowtype;
    session_row public.calendar_slots%rowtype;
    replacement_start timestamptz;
    replacement_end timestamptz;
    updated_session jsonb;
    session_total integer;
    first_start timestamptz;
begin
    select * into task from public.personal_tasks
    where id = p_task_id and owner_id = (select auth.uid()) for update;
    if not found then
        raise sqlstate 'PT404' using message = 'task_not_found';
    end if;
    select * into session_row from public.calendar_slots
    where id = p_session_id and personal_task_id = task.id and owner_id = task.owner_id;
    if not found then
        raise sqlstate 'PT404' using message = 'session_not_found';
    end if;
    if session_row.starts_at is distinct from (p_current->>'starts_at')::timestamptz
       or session_row.ends_at is distinct from (p_current->>'ends_at')::timestamptz then
        raise sqlstate 'PT409' using message = 'session_changed';
    end if;

    if p_replacement is null then
        delete from public.calendar_slots where id = session_row.id;
    else
        if jsonb_typeof(p_replacement) is distinct from 'object' then
            raise sqlstate 'PT422' using message = 'schedule_invalid';
        end if;
        perform public.validate_personal_task_sessions(task, jsonb_build_array(p_replacement), p_time_zone, session_row.id);
        replacement_start := (p_replacement->>'starts_at')::timestamptz;
        replacement_end := (p_replacement->>'ends_at')::timestamptz;

        -- The exclusion constraint checks other sessions and concurrent writes.
        -- A clash rolls back the whole UPDATE, leaving the previous time intact.
        update public.calendar_slots set starts_at = replacement_start, ends_at = replacement_end
        where id = session_row.id returning * into session_row;
        updated_session := jsonb_build_object('id', session_row.id, 'personal_task_id', task.id,
                                             'starts_at', session_row.starts_at, 'ends_at', session_row.ends_at);
    end if;

    update public.personal_tasks set session_count = task.session_count where id = task.id;
    select count(*), min(starts_at) into session_total, first_start from public.calendar_slots
    where personal_task_id = task.id and owner_id = task.owner_id;
    return jsonb_build_object('session', updated_session, 'scheduled_sessions', session_total, 'first_scheduled_at', first_start);
end;
$$;

revoke all on function public.change_personal_task_session(uuid, uuid, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.change_personal_task_session(uuid, uuid, jsonb, jsonb, text) to authenticated;

commit;
