begin;

drop function public.rangkai_team_assign(uuid, uuid, text, integer, timestamptz, public.task_priority);

create function public.rangkai_team_assign(p_team uuid, p_assignee uuid, p_title text, p_duration integer,
    p_due timestamptz, p_priority public.task_priority, p_request uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    requested_id uuid := coalesce(p_request, gen_random_uuid());
    saved public.team_tasks;
begin
    perform public.rangkai_team_role(p_team, true);
    if not exists (select 1 from public.team_members where team_id = p_team and user_id = p_assignee and role = 'member') then
        raise sqlstate 'PT422' using message = 'invalid_assignee';
    end if;

    -- The request UUID is the task ID. The primary key serializes concurrent retries.
    insert into public.team_tasks(id, team_id, assignee_id, title, duration_minutes, due_at, priority)
    values(requested_id, p_team, p_assignee, btrim(p_title), p_duration, p_due, p_priority)
    on conflict (id) do nothing returning * into saved;
    if found then return saved.id; end if;

    select * into saved from public.team_tasks where id = requested_id and team_id = p_team;
    if not found or (saved.assignee_id, saved.title, saved.duration_minutes, saved.due_at, saved.priority)
        is distinct from (p_assignee, btrim(p_title), p_duration, p_due, p_priority) then
        raise sqlstate 'PT409' using message = 'team_assignment_request_mismatch';
    end if;
    return saved.id;
end;
$$;

revoke all on function public.rangkai_team_assign(uuid, uuid, text, integer, timestamptz, public.task_priority, uuid)
    from public, anon, authenticated;
grant execute on function public.rangkai_team_assign(uuid, uuid, text, integer, timestamptz, public.task_priority, uuid)
    to authenticated;

commit;
