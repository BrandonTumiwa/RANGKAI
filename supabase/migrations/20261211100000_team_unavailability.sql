begin;

alter table public.team_tasks add column schedule_version bigint not null default 0;
alter table public.team_schedule_proposals add column old_schedule_version bigint;

create table public.team_unavailability (
    id uuid primary key,
    team_id uuid not null,
    reporter_id uuid not null,
    starts_at timestamptz,
    ends_at timestamptz,
    note text not null check (char_length(note) <= 300),
    created_at timestamptz not null default now(),
    foreign key (team_id, reporter_id) references public.team_members on delete cascade,
    unique (team_id, reporter_id, starts_at, ends_at),
    check ((starts_at is null and ends_at is null) or (starts_at is not null and ends_at is not null
        and isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at))
);
create index team_unavailability_by_reporter on public.team_unavailability(team_id, reporter_id);

create table public.team_unavailability_tasks (
    report_id uuid not null references public.team_unavailability on delete cascade,
    task_id uuid not null references public.team_tasks on delete cascade,
    schedule_version bigint not null,
    resolved_at timestamptz,
    primary key (task_id, schedule_version)
);
create index team_unavailability_tasks_by_report on public.team_unavailability_tasks(report_id);

create table public.team_unavailability_proposals (
    report_id uuid not null references public.team_unavailability on delete cascade,
    proposal_id uuid not null references public.team_schedule_proposals on delete cascade,
    primary key (report_id, proposal_id)
);
alter table public.team_unavailability enable row level security;
alter table public.team_unavailability_tasks enable row level security;
alter table public.team_unavailability_proposals enable row level security;
revoke all on public.team_unavailability, public.team_unavailability_tasks, public.team_unavailability_proposals
    from public, anon, authenticated;

create function public.rangkai_team_check_window(p_from timestamptz, p_until timestamptz)
returns void language plpgsql immutable set search_path = '' as $$
begin
    if p_from is null or p_until is null or not isfinite(p_from) or not isfinite(p_until)
        or p_until <= p_from or p_until - p_from > interval '744 hours' then
        raise sqlstate 'PT422' using message = 'team_invalid_window';
    end if;
end;
$$;

-- Report previews include non-reserving pending proposals separately.
create function public.rangkai_team_impact(p_team uuid, p_task uuid, p_from timestamptz, p_until timestamptz)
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
    where k.team_id = p_team and k.assignee_id = auth.uid() and k.work_status <> 'done' and
        ((p_task is not null and k.id = p_task and c.id is not null) or
         (p_task is null and ((c.starts_at < p_until and c.ends_at > p_from) or (s.starts_at < p_until and s.ends_at > p_from))));
    return jsonb_build_object('items', items, 'review', md5(items::text));
end;
$$;

create function public.rangkai_team_report(p_team uuid, p_request uuid, p_task uuid, p_from timestamptz,
    p_until timestamptz, p_note text, p_review text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare preview jsonb; report_id uuid;
begin
    perform public.rangkai_team_role(p_team);
    if p_request is null or p_note is null or char_length(p_note) > 300 then raise sqlstate 'PT422'; end if;
    -- Serialize reports from this team member and lock affected tasks in a consistent order.
    perform 1 from public.team_members where team_id = p_team and user_id = auth.uid() for update;
    if exists (select 1 from public.team_unavailability where id = p_request and team_id = p_team and reporter_id = auth.uid()) then
        return p_request;
    end if;
    if p_task is null then
        select id into report_id from public.team_unavailability
        where team_id = p_team and reporter_id = auth.uid() and starts_at = p_from and ends_at = p_until;
        if found then return report_id; end if;
    end if;
    perform 1 from public.team_tasks where team_id = p_team and assignee_id = auth.uid()
        and (p_task is null or id = p_task) order by id for update;
    preview := public.rangkai_team_impact(p_team, p_task, p_from, p_until);
    if (preview->>'review') is distinct from p_review then
        raise sqlstate 'PT409' using message = 'team_impact_changed';
    end if;
    if not exists (select 1 from jsonb_array_elements(preview->'items') entry
        where (entry->'approved' <> 'null'::jsonb and not (entry->>'already_reported')::boolean)
            or (p_task is null and entry->'pending' <> 'null'::jsonb)) then
        raise sqlstate 'PT409' using message = 'team_no_new_impacts';
    end if;
    insert into public.team_unavailability(id, team_id, reporter_id, starts_at, ends_at, note)
    values(p_request, p_team, auth.uid(), case when p_task is null then p_from end,
        case when p_task is null then p_until end, btrim(p_note));
    insert into public.team_unavailability_tasks(report_id, task_id, schedule_version)
    select p_request, (item->>'task_id')::uuid, (item->>'version')::bigint
    from jsonb_array_elements(preview->'items') item
    where item->'approved' <> 'null'::jsonb and not (item->>'already_reported')::boolean;
    if p_task is null then
        insert into public.team_unavailability_proposals(report_id, proposal_id)
        select p_request, (item#>>'{pending,id}')::uuid
        from jsonb_array_elements(preview->'items') item where item->'pending' <> 'null'::jsonb;
    end if;
    return p_request;
exception when unique_violation then
    raise sqlstate 'PT409' using message = 'team_impact_changed';
end;
$$;

create function public.rangkai_team_report_blocks(p_team uuid, p_user uuid, p_from timestamptz, p_until timestamptz)
returns boolean language sql stable set search_path = '' as $$
    select exists (select 1 from public.team_unavailability r
        where r.team_id = p_team and r.reporter_id = p_user and r.ends_at > statement_timestamp()
            and r.starts_at < p_until and r.ends_at > p_from);
$$;

-- The private helpers keep calendar rows inside PostgreSQL. The public RPC returns
-- actual slots for tasks in this report, with one verified option per alternate member.
create function public.rangkai_team_free_gaps(p_team uuid, p_user uuid, p_task uuid, p_from timestamptz,
    p_until timestamptz, p_reserved tstzmultirange)
returns tstzmultirange language sql stable set search_path = '' as $$
    select case when p_from >= p_until then '{}'::tstzmultirange
        else tstzmultirange(tstzrange(p_from, p_until, '[)')) - p_reserved - coalesce((
            select range_agg(tstzrange(b.starts_at, b.ends_at, '[)')) from (
                select c.starts_at, c.ends_at from public.calendar_slots c
                where c.owner_id = p_user and (p_task is null or c.team_task_id is distinct from p_task)
                    and c.starts_at < p_until and c.ends_at > p_from
                union all
                select r.starts_at, r.ends_at from public.team_unavailability r
                where r.team_id = p_team and r.reporter_id = p_user and r.ends_at > statement_timestamp()
                    and r.starts_at < p_until and r.ends_at > p_from
            ) b
        ), '{}'::tstzmultirange) end;
$$;

create function public.rangkai_team_gap_options(p_gaps tstzmultirange, p_duration interval,
    p_old timestamptz, p_due timestamptz)
returns jsonb language sql stable set search_path = '' as $$
    with rounded as (
        select date_trunc('minute', lower(gap)) + case when lower(gap) = date_trunc('minute', lower(gap))
            then interval '0' else interval '1 minute' end as first_start,
            date_trunc('minute', upper(gap) - p_duration) as last_start
        from unnest(p_gaps) gap
    ), fits as (
        select first_start + case when first_start = p_old then interval '1 minute' else interval '0' end as first_start,
            last_start from rounded
    ), options as (
        select first_start starts_at, 0 preference from fits where first_start <= last_start
        union all
        select last_start, 1 from fits where first_start < last_start and last_start is distinct from p_old
        order by preference, starts_at limit 3
    )
    select coalesce(jsonb_agg(jsonb_build_object('starts_at', starts_at, 'ends_at', starts_at + p_duration,
        'slack_minutes', floor(extract(epoch from (p_due - starts_at - p_duration)) / 60))
        order by preference, starts_at), '[]'::jsonb)
    from options;
$$;

create function public.rangkai_team_report_options(p_team uuid, p_report uuid, p_from timestamptz, p_until timestamptz)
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
        where u.report_id = p_report and u.resolved_at is null and k.work_status <> 'done'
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

drop function public.rangkai_team_propose(uuid, uuid, timestamptz);
create function public.rangkai_team_propose(p_team uuid, p_task uuid, p_start timestamptz, p_version bigint default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; current_slot public.calendar_slots; proposal uuid; proposal_status text; finishes timestamptz;
begin
    perform public.rangkai_team_role(p_team);
    perform 1 from public.team_members where team_id = p_team and user_id = auth.uid() for share;
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found or task.assignee_id <> auth.uid() then raise sqlstate 'PT403'; end if;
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

revoke all on function public.rangkai_team_check_window(timestamptz, timestamptz),
    public.rangkai_team_report_blocks(uuid, uuid, timestamptz, timestamptz),
    public.rangkai_team_free_gaps(uuid, uuid, uuid, timestamptz, timestamptz, tstzmultirange),
    public.rangkai_team_gap_options(tstzmultirange, interval, timestamptz, timestamptz),
    public.rangkai_team_impact(uuid, uuid, timestamptz, timestamptz),
    public.rangkai_team_report(uuid, uuid, uuid, timestamptz, timestamptz, text, text),
    public.rangkai_team_report_options(uuid, uuid, timestamptz, timestamptz),
    public.rangkai_team_propose(uuid, uuid, timestamptz, bigint) from public, anon, authenticated;
grant execute on function public.rangkai_team_impact(uuid, uuid, timestamptz, timestamptz),
    public.rangkai_team_report(uuid, uuid, uuid, timestamptz, timestamptz, text, text),
    public.rangkai_team_report_options(uuid, uuid, timestamptz, timestamptz),
    public.rangkai_team_propose(uuid, uuid, timestamptz, bigint) to authenticated;

commit;
