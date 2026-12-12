begin;

-- Route edits through the lock and session check. Keep INSERT and UPDATE
-- (completed) available to the existing create and completion endpoints.
revoke update (title, duration_minutes, due_at, priority, session_count)
    on public.personal_tasks from authenticated;

create function public.rangkai_personal_edit_task(
    p_task_id uuid, p_title text, p_duration_minutes integer, p_due_at timestamptz,
    p_priority public.task_priority, p_session_count integer
)
returns table (
    id uuid, title text, duration_minutes integer, due_at timestamptz,
    priority public.task_priority, session_count integer, completed boolean
)
language plpgsql security definer set search_path = '' as $$
begin
    -- Schedule saves and moves lock this same task row before touching slots.
    perform 1 from public.personal_tasks t
    where t.id = p_task_id and t.owner_id = (select auth.uid())
    for update;
    if not found then
        raise sqlstate 'PT404' using message = 'task_not_found';
    end if;

    if exists (select 1 from public.calendar_slots s where s.personal_task_id = p_task_id) then
        raise sqlstate 'PT409' using message = 'task_already_scheduled';
    end if;

    return query
    update public.personal_tasks t
    set title = btrim(p_title), duration_minutes = p_duration_minutes, due_at = p_due_at,
        priority = p_priority, session_count = p_session_count
    where t.id = p_task_id and t.owner_id = (select auth.uid())
    returning t.id, t.title, t.duration_minutes, t.due_at, t.priority, t.session_count, t.completed;
end;
$$;

create function public.rangkai_team_read_all_notifications()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
    update public.team_notifications
    set read_at = statement_timestamp()
    where recipient_id = (select auth.uid()) and read_at is null;

    return public.rangkai_team_notifications();
end;
$$;

revoke all on function
    public.rangkai_personal_edit_task(uuid, text, integer, timestamptz, public.task_priority, integer),
    public.rangkai_team_read_all_notifications()
    from public, anon, authenticated;
grant execute on function
    public.rangkai_personal_edit_task(uuid, text, integer, timestamptz, public.task_priority, integer),
    public.rangkai_team_read_all_notifications()
    to authenticated;

commit;
