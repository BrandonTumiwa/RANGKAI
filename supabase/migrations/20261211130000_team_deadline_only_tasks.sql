begin;

-- NULL is a deadline-only task. The existing CHECK still rejects zero and negative durations.
-- Assignment receipts already hash JSON null distinctly and retain existing positive-duration hashes.
alter table public.team_tasks alter column duration_minutes drop not null;

create or replace function public.rangkai_team_propose(p_team uuid, p_task uuid, p_start timestamptz, p_version bigint default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; current_slot public.calendar_slots; proposal uuid; proposal_status text; finishes timestamptz;
begin
    perform public.rangkai_team_role(p_team);
    perform 1 from public.team_members where team_id = p_team and user_id = auth.uid() for share;
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found or task.assignee_id <> auth.uid() then raise sqlstate 'PT403'; end if;
    if task.duration_minutes is null then raise sqlstate 'PT422' using message = 'team_task_needs_no_slot'; end if;
    if not isfinite(p_start) or p_start is null then raise sqlstate 'PT422'; end if;
    select id, status into proposal, proposal_status from public.team_schedule_proposals
    where task_id = p_task and proposer_id = auth.uid() and starts_at = p_start
        and ((status = 'pending' and coalesce(old_schedule_version, 0) = task.schedule_version)
            or (status = 'approved' and p_version = coalesce(old_schedule_version, 0)
                and p_version + 1 = task.schedule_version));
    if proposal_status = 'approved' then return proposal; end if;
    if p_version is not null and p_version <> task.schedule_version then
        raise sqlstate 'PT409' using message = 'team_proposal_changed';
    end if;
    if task.work_status = 'done' then raise sqlstate 'PT409' using message = 'team_task_done'; end if;
    finishes := p_start + task.duration_minutes * interval '1 minute';
    if finishes > task.due_at then raise sqlstate 'PT422' using message = 'team_deadline'; end if;
    select * into current_slot from public.calendar_slots where team_task_id = p_task and owner_id = task.assignee_id;
    if current_slot.starts_at is not distinct from p_start then raise sqlstate 'PT422' using message = 'same_team_slot'; end if;
    if public.rangkai_team_report_blocks(p_team, task.assignee_id, p_start, finishes) then
        raise sqlstate 'PT409' using message = 'team_reported_unavailable';
    end if;
    if proposal is not null then return proposal; end if;
    if exists (select 1 from public.calendar_slots c where c.owner_id = task.assignee_id
        and c.id is distinct from current_slot.id and c.starts_at < finishes and c.ends_at > p_start) then
        raise sqlstate 'PT409' using message = 'team_unavailable';
    end if;
    insert into public.team_schedule_proposals(task_id, proposer_id, old_starts_at, old_ends_at, starts_at, ends_at, old_schedule_version)
    values(p_task, auth.uid(), current_slot.starts_at, current_slot.ends_at, p_start, finishes, task.schedule_version) returning id into proposal;
    return proposal;
exception when unique_violation then
    raise sqlstate 'PT409' using message = 'pending_team_proposal';
end;
$$;

create or replace function public.rangkai_team_decide(p_team uuid, p_proposal uuid, p_approve boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; proposal public.team_schedule_proposals; current_slot public.calendar_slots; decision text;
begin
    perform public.rangkai_team_role(p_team, true);
    -- Match the report lock order so range validation and decisions are serialized.
    perform 1 from public.team_members m join public.team_tasks k on k.team_id = m.team_id and k.assignee_id = m.user_id
    join public.team_schedule_proposals s on s.task_id = k.id
    where m.team_id = p_team and s.id = p_proposal for share of m;
    select k.* into task from public.team_tasks k join public.team_schedule_proposals s on s.task_id = k.id
    where s.id = p_proposal and k.team_id = p_team for update of k;
    if not found then raise sqlstate 'PT404'; end if;
    select * into proposal from public.team_schedule_proposals where id = p_proposal and task_id = task.id for update;
    if proposal.status <> 'pending' then
        if (p_approve and proposal.status in ('approved', 'conflict')) or (not p_approve and proposal.status = 'rejected') then
            return proposal.status;
        end if;
        raise sqlstate 'PT409' using message = 'team_already_decided';
    end if;
    if p_approve is true then
        select * into current_slot from public.calendar_slots where team_task_id = task.id and owner_id = task.assignee_id;
        if task.duration_minutes is null then raise sqlstate 'PT422' using message = 'team_task_needs_no_slot'; end if;
        if task.work_status = 'done' or coalesce(proposal.old_schedule_version, 0) <> task.schedule_version
            or current_slot.starts_at is distinct from proposal.old_starts_at or current_slot.ends_at is distinct from proposal.old_ends_at
            or proposal.proposer_id <> task.assignee_id or proposal.ends_at > task.due_at
            or proposal.ends_at - proposal.starts_at <> task.duration_minutes * interval '1 minute' then
            raise sqlstate 'PT409' using message = 'team_proposal_changed';
        end if;
        if public.rangkai_team_report_blocks(p_team, task.assignee_id, proposal.starts_at, proposal.ends_at) then
            decision := 'conflict';
        else
          begin
            if current_slot.id is null then
                insert into public.calendar_slots(owner_id, kind, team_task_id, title, starts_at, ends_at)
                values(task.assignee_id, 'team_task', task.id, task.title, proposal.starts_at, proposal.ends_at);
            else
                update public.calendar_slots set starts_at = proposal.starts_at, ends_at = proposal.ends_at
                where id = current_slot.id;
            end if;
            decision := 'approved';
        exception when exclusion_violation then
            -- Return only a generic conflict. PostgreSQL details contain private ranges.
            decision := 'conflict';
          end;
        end if;
        if decision = 'approved' then
            update public.team_unavailability_tasks set resolved_at = now()
            where task_id = task.id and schedule_version = task.schedule_version and resolved_at is null;
            update public.team_tasks set schedule_version = schedule_version + 1 where id = task.id;
        end if;
    elsif p_approve is false then
        decision := 'rejected';
    else
        raise sqlstate 'PT422';
    end if;
    update public.team_schedule_proposals set status = decision, decided_at = now(), decided_by = auth.uid() where id = proposal.id;
    return decision;
end;
$$;

commit;
