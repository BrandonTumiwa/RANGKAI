begin;

create table public.team_deadline_requests (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.team_tasks on delete cascade,
    requester_id uuid not null references public.profiles on delete cascade,
    old_due_at timestamptz not null,
    proposed_due_at timestamptz not null,
    reason text not null check (char_length(reason) between 1 and 300 and reason ~ '[^[:space:]]'),
    status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'closed')),
    closed_reason text check (closed_reason in ('task_inactive', 'deadline_changed')),
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    decided_by uuid references public.profiles on delete set null,
    check (isfinite(old_due_at) and isfinite(proposed_due_at) and proposed_due_at > old_due_at),
    check ((status = 'closed') = (closed_reason is not null)),
    check ((status = 'pending') = (decided_at is null))
);
create unique index team_deadline_one_pending on public.team_deadline_requests(task_id) where status = 'pending';
create index team_deadline_requests_history on public.team_deadline_requests(task_id, created_at desc);
alter table public.team_deadline_requests enable row level security;
revoke all on public.team_deadline_requests from public, anon, authenticated;

create function public.rangkai_team_request_deadline(p_team uuid, p_task uuid, p_due timestamptz, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; extension public.team_deadline_requests; request_id uuid;
begin
    perform public.rangkai_team_role(p_team);
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found or task.assignee_id is distinct from auth.uid() then raise sqlstate 'PT403'; end if;
    if task.cancelled_at is not null or task.work_status = 'done' or task.duration_minutes is not null then
        raise sqlstate 'PT409' using message = 'team_deadline_task_ineligible';
    end if;
    if p_due is null or not isfinite(p_due) or p_due <= task.due_at then
        raise sqlstate 'PT422' using message = 'team_extension_not_later';
    end if;
    if p_reason is null or char_length(btrim(p_reason)) not between 1 and 300 or p_reason !~ '[^[:space:]]' then
        raise sqlstate 'PT422' using message = 'team_extension_invalid_reason';
    end if;
    select * into extension from public.team_deadline_requests where task_id = p_task and status = 'pending';
    if found then
        if extension.proposed_due_at = p_due and extension.reason = btrim(p_reason) then return extension.id; end if;
        raise sqlstate 'PT409' using message = 'team_extension_pending';
    end if;
    insert into public.team_deadline_requests(task_id, requester_id, old_due_at, proposed_due_at, reason)
    values(p_task, auth.uid(), task.due_at, p_due, btrim(p_reason)) returning id into request_id;
    return request_id;
end;
$$;

create function public.rangkai_team_decide_deadline(p_team uuid, p_request uuid, p_approve boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; extension public.team_deadline_requests; outcome text; closure text;
begin
    perform public.rangkai_team_role(p_team, true);
    if p_approve is null then raise sqlstate 'PT422'; end if;
    -- Lock in task-first order, the same order used by completion and cancellation.
    select k.* into task from public.team_tasks k join public.team_deadline_requests d on d.task_id = k.id
    where d.id = p_request and k.team_id = p_team for update of k;
    if not found then raise sqlstate 'PT404'; end if;
    select * into extension from public.team_deadline_requests where id = p_request and task_id = task.id for update;

    if extension.status = 'closed' then return extension.status; end if;
    if extension.status <> 'pending' then
        if (p_approve and extension.status = 'approved') or (not p_approve and extension.status = 'rejected') then
            return extension.status;
        end if;
        raise sqlstate 'PT409' using message = 'team_extension_already_decided';
    end if;

    if task.cancelled_at is not null or task.work_status = 'done' or task.duration_minutes is not null
        or task.assignee_id is distinct from extension.requester_id then
        outcome := 'closed';
        closure := 'task_inactive';
    elsif p_approve and task.due_at is distinct from extension.old_due_at then
        outcome := 'closed';
        closure := 'deadline_changed';
    elsif p_approve then
        update public.team_tasks set due_at = extension.proposed_due_at where id = task.id;
        outcome := 'approved';
    else
        outcome := 'rejected';
    end if;

    update public.team_deadline_requests set status = outcome, closed_reason = closure,
        decided_at = clock_timestamp(), decided_by = auth.uid() where id = extension.id;
    return outcome;
end;
$$;

create function public.rangkai_team_close_inactive_deadlines()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    update public.team_deadline_requests set status = 'closed', closed_reason = 'task_inactive',
        decided_at = clock_timestamp(), decided_by = auth.uid()
    where task_id = new.id and status = 'pending';
    return new;
end;
$$;

create trigger team_tasks_close_inactive_deadlines
after update of work_status, cancelled_at on public.team_tasks
for each row when (new.work_status = 'done' or new.cancelled_at is not null)
execute function public.rangkai_team_close_inactive_deadlines();

create or replace function public.rangkai_team_detail(p_team uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actual_role text := public.rangkai_team_role(p_team);
begin
    return (select jsonb_build_object(
        'id', t.id, 'name', t.name, 'role', actual_role, 'user_id', auth.uid(), 'project_note', t.project_note,
        'range_reports', (select coalesce(jsonb_agg(jsonb_build_object(
            'report_id', r.id, 'reporter_id', r.reporter_id, 'starts_at', r.starts_at, 'ends_at', r.ends_at, 'note', r.note,
            'pending_impacts', (select coalesce(jsonb_agg(jsonb_build_object('task_id', s.task_id, 'proposal_id', s.id)
                order by s.starts_at, s.id), '[]'::jsonb)
                from public.team_unavailability_proposals p join public.team_schedule_proposals s on s.id = p.proposal_id
                where p.report_id = r.id)
        ) order by r.starts_at, r.id), '[]'::jsonb) from public.team_unavailability r
        where r.team_id = p_team and r.ends_at > statement_timestamp()
            and (actual_role = 'leader' or r.reporter_id = auth.uid())),
        'invite_code', case when actual_role = 'leader' then t.invite_code end,
        'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'role', m.role, 'name', p.display_name)
                              order by m.role, p.display_name, m.user_id)
                    from public.team_members m join public.profiles p on p.id = m.user_id where m.team_id = p_team),
        'tasks', (select coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object(
                      'slot', case when c.id is not null then jsonb_build_object('starts_at', c.starts_at, 'ends_at', c.ends_at) end,
                      'proposals', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id), '[]'::jsonb)
                                    from public.team_schedule_proposals s where s.task_id = k.id),
                      'unavailability', case when u.task_id is not null then jsonb_build_object(
                          'report_id', r.id, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
                          'note', case when actual_role = 'leader' or r.reporter_id = auth.uid() then r.note end)
                      end,
                      'deadline_requests', (select coalesce(jsonb_agg(jsonb_build_object(
                          'id', d.id, 'old_due_at', d.old_due_at, 'proposed_due_at', d.proposed_due_at,
                          'reason', case when actual_role = 'leader' or d.requester_id = auth.uid() then d.reason end,
                          'status', d.status, 'closed_reason', d.closed_reason, 'created_at', d.created_at,
                          'decided_at', d.decided_at, 'decided_by', d.decided_by)
                          order by d.created_at desc, d.id), '[]'::jsonb)
                          from public.team_deadline_requests d where d.task_id = k.id),
                      'checklist', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title, 'completed', i.completed)
                                                  order by i.created_at, i.id), '[]'::jsonb)
                                    from public.team_task_checklist i where i.task_id = k.id)
                  ) order by k.priority desc, k.due_at, k.id), '[]'::jsonb)
                  from public.team_tasks k left join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = k.assignee_id
                  left join public.team_unavailability_tasks u on u.task_id = k.id and u.schedule_version = k.schedule_version
                      and u.resolved_at is null and k.work_status <> 'done'
                  left join public.team_unavailability r on r.id = u.report_id
                  where k.team_id = p_team)
    ) from public.teams t where t.id = p_team);
end;
$$;

create or replace function public.rangkai_team_delete_task(p_team uuid, p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks;
begin
    perform public.rangkai_team_role(p_team, true);
    -- Proposal, approval and progress RPCs all take this task lock before writing.
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
    if task.cancelled_at is not null then raise sqlstate 'PT409' using message = 'team_task_cancelled'; end if;
    if task.schedule_version > 0 or exists (select 1 from public.calendar_slots where team_task_id = p_task) then
        raise sqlstate 'PT409' using message = 'team_task_has_schedule';
    end if;
    if exists (select 1 from public.team_schedule_proposals where task_id = p_task) then
        raise sqlstate 'PT409' using message = 'team_task_has_proposals';
    end if;
    if exists (select 1 from public.team_deadline_requests where task_id = p_task) then
        raise sqlstate 'PT409' using message = 'team_task_has_deadline_requests';
    end if;
    if task.has_progress_history then
        raise sqlstate 'PT409' using message = 'team_task_has_progress';
    end if;
    delete from public.team_tasks where id = p_task and team_id = p_team;
    update public.team_task_assignment_receipts set payload_hash = null where id = p_task and team_id = p_team;
end;
$$;

revoke all on function public.rangkai_team_request_deadline(uuid, uuid, timestamptz, text),
    public.rangkai_team_decide_deadline(uuid, uuid, boolean), public.rangkai_team_close_inactive_deadlines()
    from public, anon, authenticated;
grant execute on function public.rangkai_team_request_deadline(uuid, uuid, timestamptz, text),
    public.rangkai_team_decide_deadline(uuid, uuid, boolean) to authenticated;

commit;
