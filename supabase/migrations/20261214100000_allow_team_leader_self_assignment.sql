begin;

-- The actor must still be the team leader. Any roster member may receive work.
create or replace function public.rangkai_team_assign(p_team uuid, p_assignee uuid, p_title text, p_duration integer,
    p_due timestamptz, p_priority public.task_priority, p_request uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    requested_id uuid := coalesce(p_request, gen_random_uuid());
    requested_hash bytea := public.rangkai_team_assignment_hash(p_assignee, p_title, p_duration, p_due, p_priority);
    saved_hash bytea;
begin
    perform public.rangkai_team_role(p_team, true);
    if not exists (select 1 from public.team_members where team_id = p_team and user_id = p_assignee) then
        raise sqlstate 'PT422' using message = 'invalid_assignee';
    end if;

    insert into public.team_task_assignment_receipts(id, team_id, payload_hash)
    values(requested_id, p_team, requested_hash)
    on conflict (id) do nothing;
    if found then
        insert into public.team_tasks(id, team_id, assignee_id, title, duration_minutes, due_at, priority)
        values(requested_id, p_team, p_assignee, btrim(p_title), p_duration, p_due, p_priority);
        return requested_id;
    end if;

    select payload_hash into saved_hash from public.team_task_assignment_receipts
    where id = requested_id and team_id = p_team;
    if not found then raise sqlstate 'PT409' using message = 'team_assignment_request_mismatch'; end if;
    if saved_hash is null then raise sqlstate 'PT409' using message = 'team_assignment_task_deleted'; end if;
    if saved_hash is distinct from requested_hash then
        raise sqlstate 'PT409' using message = 'team_assignment_request_mismatch';
    end if;
    perform 1 from public.team_tasks where id = requested_id and team_id = p_team for key share;
    if not found then raise sqlstate 'PT409' using message = 'team_assignment_task_deleted'; end if;
    return requested_id;
end;
$$;

commit;

