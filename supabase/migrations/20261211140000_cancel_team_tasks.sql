begin;

alter table public.team_tasks add column cancelled_at timestamptz,
    add column cancelled_by uuid references public.profiles on delete set null;

alter table public.team_schedule_proposals drop constraint team_schedule_proposals_status_check,
    add constraint team_schedule_proposals_status_check
        check (status in ('pending', 'approved', 'rejected', 'conflict', 'cancelled'));

create function public.rangkai_team_cancel_task(p_team uuid, p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; cancelled timestamptz;
begin
    perform public.rangkai_team_role(p_team, true);
    -- Proposal and approval RPCs take the same task lock before writing.
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
    if task.cancelled_at is not null then return; end if;
    if task.work_status = 'done' then raise sqlstate 'PT409' using message = 'team_task_done'; end if;

    cancelled := clock_timestamp();
    update public.team_tasks set cancelled_at = cancelled, cancelled_by = auth.uid() where id = task.id;
    update public.team_schedule_proposals set status = 'cancelled', decided_at = cancelled, decided_by = auth.uid()
    where task_id = task.id and status = 'pending';
    delete from public.calendar_slots where team_task_id = task.id and starts_at > cancelled;
    update public.team_unavailability_tasks set resolved_at = cancelled
    where task_id = task.id and resolved_at is null;
end;
$$;

create or replace function public.rangkai_team_propose(p_team uuid, p_task uuid, p_start timestamptz, p_version bigint default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; current_slot public.calendar_slots; proposal uuid; proposal_status text; finishes timestamptz;
begin
    perform public.rangkai_team_role(p_team);
    perform 1 from public.team_members where team_id = p_team and user_id = auth.uid() for share;
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found or task.assignee_id <> auth.uid() then raise sqlstate 'PT403'; end if;
    if task.cancelled_at is not null then raise sqlstate 'PT409' using message = 'team_task_cancelled'; end if;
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
    if task.cancelled_at is not null then raise sqlstate 'PT409' using message = 'team_task_cancelled'; end if;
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

create or replace function public.rangkai_team_impact(p_team uuid, p_task uuid, p_from timestamptz, p_until timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare items jsonb;
begin
    perform public.rangkai_team_role(p_team);
    if p_task is null then
        perform public.rangkai_team_check_window(p_from, p_until);
        if p_until <= statement_timestamp() then raise sqlstate 'PT422' using message = 'team_absence_ended'; end if;
    elsif not exists (select 1 from public.team_tasks where id = p_task and team_id = p_team and assignee_id = auth.uid()) then
        raise sqlstate 'PT403';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('task_id', k.id, 'title', k.title, 'version', k.schedule_version,
        'approved', case when c.id is not null and (p_task is not null or (c.starts_at < p_until and c.ends_at > p_from))
            then jsonb_build_object('starts_at', c.starts_at, 'ends_at', c.ends_at) end,
        'pending', case when s.id is not null and (p_task is not null or (s.starts_at < p_until and s.ends_at > p_from))
            then jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'ends_at', s.ends_at) end,
        'already_reported', u.task_id is not null) order by k.id), '[]'::jsonb) into items
    from public.team_tasks k
    left join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = k.assignee_id
    left join public.team_schedule_proposals s on s.task_id = k.id and s.status = 'pending'
    left join public.team_unavailability_tasks u on u.task_id = k.id and u.schedule_version = k.schedule_version
        and u.resolved_at is null
    where k.team_id = p_team and k.assignee_id = auth.uid() and k.work_status <> 'done' and k.cancelled_at is null and
        ((p_task is not null and k.id = p_task and c.id is not null) or
         (p_task is null and ((c.starts_at < p_until and c.ends_at > p_from) or (s.starts_at < p_until and s.ends_at > p_from))));
    return jsonb_build_object('items', items, 'review', md5(items::text));
end;
$$;

create or replace function public.rangkai_team_report_options(p_team uuid, p_report uuid, p_from timestamptz, p_until timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    actual_role text := public.rangkai_team_role(p_team);
    reporter uuid;
    task record;
    search_start timestamptz := greatest(p_from, statement_timestamp());
    search_end timestamptz;
    duration interval;
    gaps tstzmultirange;
    reserved tstzmultirange := '{}'::tstzmultirange;
    recommendations jsonb := '{}'::jsonb;
    best jsonb;
    options jsonb;
    alternatives jsonb;
    longest bigint;
    task_data jsonb := '[]'::jsonb;
    result jsonb := '[]'::jsonb;
begin
    perform public.rangkai_team_check_window(p_from, p_until);
    select reporter_id into reporter from public.team_unavailability where id = p_report and team_id = p_team;
    if not found then raise sqlstate 'PT404'; end if;
    if actual_role <> 'leader' and reporter <> auth.uid() then raise sqlstate 'PT403'; end if;

    -- Allocate one recommendation per task, retaining every other committed reservation.
    for task in
        select k.id, k.schedule_version, k.due_at, k.duration_minutes, c.starts_at old_start
        from public.team_unavailability_tasks u join public.team_tasks k on k.id = u.task_id
        join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = reporter
        where u.report_id = p_report and u.resolved_at is null and k.work_status <> 'done' and k.cancelled_at is null
            and not exists (select 1 from public.team_schedule_proposals p where p.task_id = k.id and p.status = 'pending')
            and k.assignee_id = reporter and k.schedule_version = u.schedule_version
        order by k.priority desc, k.due_at, k.id
    loop
        search_end := least(task.due_at, p_until);
        duration := task.duration_minutes * interval '1 minute';
        gaps := public.rangkai_team_free_gaps(p_team, reporter, task.id, search_start, search_end, reserved);
        best := public.rangkai_team_gap_options(gaps, duration, task.old_start, task.due_at)->0;
        if best is not null then
            recommendations := recommendations || jsonb_build_object(task.id::text, best);
            reserved := reserved + tstzmultirange(tstzrange((best->>'starts_at')::timestamptz, (best->>'ends_at')::timestamptz, '[)'));
        end if;
        task_data := task_data || jsonb_build_array(jsonb_build_object('task_id', task.id, 'version', task.schedule_version,
            'due_at', task.due_at, 'duration_minutes', task.duration_minutes, 'old_start', task.old_start));
    end loop;

    -- Alternatives must also fit around the other recommendations in this plan.
    for task in
        select * from jsonb_to_recordset(task_data)
            as row(task_id uuid, version bigint, due_at timestamptz, duration_minutes integer, old_start timestamptz)
    loop
        search_end := least(task.due_at, p_until);
        duration := task.duration_minutes * interval '1 minute';
        best := recommendations->(task.task_id::text);
        gaps := public.rangkai_team_free_gaps(p_team, reporter, task.task_id, search_start, search_end,
            reserved - case when best is null then '{}'::tstzmultirange else
                tstzmultirange(tstzrange((best->>'starts_at')::timestamptz, (best->>'ends_at')::timestamptz, '[)')) end);
        options := public.rangkai_team_gap_options(gaps, duration, task.old_start, task.due_at);
        if best is not null then
            options := jsonb_build_array(best) || coalesce((
                select jsonb_agg(choice order by position) from (
                    select choice, position from jsonb_array_elements(options) with ordinality o(choice, position)
                    where choice->>'starts_at' <> best->>'starts_at' order by position limit 2
                ) extras
            ), '[]'::jsonb);
        end if;
        select coalesce(max(floor(extract(epoch from (upper(gap) - lower(gap))) / 60)), 0)
            into longest from unnest(gaps) gap;
        alternatives := '[]'::jsonb;
        if actual_role = 'leader' and jsonb_array_length(options) = 0 and search_start < search_end then
            select coalesce(jsonb_agg(jsonb_build_object('member_id', m.user_id, 'slot', available.slot)
                order by m.user_id), '[]'::jsonb) into alternatives
            from public.team_members m cross join lateral (
                select public.rangkai_team_gap_options(
                    public.rangkai_team_free_gaps(p_team, m.user_id, null, search_start, search_end, '{}'::tstzmultirange),
                    duration, null, task.due_at)->0 as slot
            ) available
            where m.team_id = p_team and m.role = 'member' and m.user_id <> reporter and available.slot is not null;
        end if;
        result := result || jsonb_build_array(jsonb_build_object(
            'task_id', task.task_id, 'version', task.version, 'candidates', options, 'recommended', best,
            'checked_window', case when search_start < search_end then
                jsonb_build_object('starts_at', search_start, 'ends_at', search_end) end,
            'longest_minutes', longest, 'alternatives', alternatives));
    end loop;
    return result;
end;
$$;

create or replace function public.rangkai_team_lock_editable_task(p_team uuid, p_task uuid)
returns void language plpgsql set search_path = '' as $$
declare actual_role text := public.rangkai_team_role(p_team); task public.team_tasks;
begin
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
    if actual_role <> 'leader' and task.assignee_id is distinct from auth.uid() then raise sqlstate 'PT403'; end if;
    if task.cancelled_at is not null then raise sqlstate 'PT409' using message = 'team_task_cancelled'; end if;
end;
$$;

create or replace function public.rangkai_team_edit_task(p_team uuid, p_task uuid, p_title text, p_description text)
returns void language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks;
begin
    perform public.rangkai_team_role(p_team, true);
    if p_title is null or char_length(btrim(p_title)) not between 1 and 200 or p_title !~ '[^[:space:]]'
        or p_description is null or char_length(p_description) > 2000 then
        raise sqlstate 'PT422' using message = 'team_task_invalid_text';
    end if;
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
    if task.cancelled_at is not null then raise sqlstate 'PT409' using message = 'team_task_cancelled'; end if;
    update public.team_tasks set title = btrim(p_title), description = btrim(p_description)
    where id = p_task and team_id = p_team;
    -- Calendar cards for the assignee use a copy of the title.
    update public.calendar_slots set title = btrim(p_title) where team_task_id = p_task;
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
    if task.has_progress_history then
        raise sqlstate 'PT409' using message = 'team_task_has_progress';
    end if;
    delete from public.team_tasks where id = p_task and team_id = p_team;
    update public.team_task_assignment_receipts set payload_hash = null where id = p_task and team_id = p_team;
end;
$$;

revoke all on function public.rangkai_team_cancel_task(uuid, uuid) from public, anon, authenticated;
grant execute on function public.rangkai_team_cancel_task(uuid, uuid) to authenticated;

commit;
