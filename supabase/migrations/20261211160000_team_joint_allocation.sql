begin;

create type public.rangkai_team_joint_task as (
    id uuid,
    schedule_version bigint,
    priority public.task_priority,
    due_at timestamptz,
    duration_minutes integer,
    old_start timestamptz,
    available tstzmultirange
);

create function public.rangkai_team_joint_first_start(p_gaps tstzmultirange, p_duration interval,
    p_old timestamptz, p_after timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
    with bounds as (
        select greatest(lower(gap), p_after) as earliest, upper(gap) as limit_at
        from unnest(p_gaps) gap where upper(gap) > p_after
    ), rounded as (
        select date_trunc('minute', earliest) + case when earliest = date_trunc('minute', earliest)
            then interval '0' else interval '1 minute' end as starts_at, limit_at
        from bounds
    ), fits as (
        select starts_at + case when starts_at = p_old then interval '1 minute' else interval '0' end as starts_at,
            limit_at from rounded
    )
    select min(starts_at) from fits where starts_at + p_duration <= limit_at;
$$;

create function public.rangkai_team_joint_plan_ranges(p_tasks public.rangkai_team_joint_task[], p_plan jsonb)
returns tstzmultirange language sql stable set search_path = '' as $$
    select coalesce(range_agg(tstzrange(s.starts_at, s.starts_at + t.duration_minutes * interval '1 minute', '[)')),
        '{}'::tstzmultirange)
    from unnest(p_tasks) t cross join lateral (select (p_plan->>t.id::text)::timestamptz as starts_at) s
    where s.starts_at is not null;
$$;

create function public.rangkai_team_joint_plan_better(p_tasks public.rangkai_team_joint_task[], p_new jsonb, p_old jsonb)
returns boolean language sql stable set search_path = '' as $$
    with scores as (
        select v.position, array[
            count(*) filter (where t.priority = 'high'),
            count(*) filter (where t.priority = 'medium'),
            count(*) filter (where t.priority = 'low')
        ] as counts,
        coalesce(array_agg(t.due_at order by t.due_at, t.priority desc, t.id) filter (where t.id is not null), '{}'::timestamptz[]) as deadlines,
        coalesce(array_agg((v.plan->>t.id::text)::timestamptz order by t.due_at, t.priority desc, t.id)
            filter (where t.id is not null), '{}'::timestamptz[]) as starts,
        coalesce(array_agg(t.id order by t.due_at, t.priority desc, t.id) filter (where t.id is not null), '{}'::uuid[]) as ids
        from (values (1, p_new), (2, p_old)) v(position, plan)
        left join unnest(p_tasks) t on v.plan ? t.id::text
        group by v.position
    )
    select a.counts > b.counts or (a.counts = b.counts and (a.deadlines, a.starts, a.ids) < (b.deadlines, b.starts, b.ids))
    from scores a cross join scores b where a.position = 1 and b.position = 2;
$$;

create function public.rangkai_team_joint_fill(p_tasks public.rangkai_team_joint_task[], p_plan jsonb, p_start timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
    reserved tstzmultirange := public.rangkai_team_joint_plan_ranges(p_tasks, p_plan);
    task public.rangkai_team_joint_task;
    duration interval;
    starts_at timestamptz;
begin
    foreach task in array p_tasks loop
        if p_plan ? task.id::text then continue; end if;
        duration := task.duration_minutes * interval '1 minute';
        starts_at := public.rangkai_team_joint_first_start(task.available - reserved, duration, task.old_start, p_start);
        if starts_at is not null then
            p_plan := p_plan || jsonb_build_object(task.id::text, starts_at);
            reserved := reserved + tstzmultirange(tstzrange(starts_at, starts_at + duration, '[)'));
        end if;
    end loop;
    return p_plan;
end;
$$;

create function public.rangkai_team_joint_allocate(p_tasks public.rangkai_team_joint_task[], p_start timestamptz, p_limit integer)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
    n integer := least(cardinality(p_tasks), p_limit);
    state_count integer := 1 << n;
    exact_tasks public.rangkai_team_joint_task[] := p_tasks[1:n];
    finishes timestamptz[] := array_fill(null::timestamptz, array[state_count]);
    plans jsonb[] := array_fill(null::jsonb, array[state_count]);
    best jsonb := '{}'::jsonb;
    baseline jsonb;
    candidate jsonb;
    task public.rangkai_team_joint_task;
    next_state integer;
    starts_at timestamptz;
    ends_at timestamptz;
    duration interval;
begin
    finishes[1] := p_start;
    plans[1] := '{}'::jsonb;
    -- An earlier finish for the same subset leaves at least as much room for
    -- every remaining task. Try all orders by appending each unscheduled task.
    for state in 0..state_count-1 loop
        if finishes[state+1] is null then continue; end if;
        if public.rangkai_team_joint_plan_better(exact_tasks, plans[state+1], best) then
            best := plans[state+1];
        end if;
        for i in 1..n loop
            if (state & (1 << (i-1))) <> 0 then continue; end if;
            task := p_tasks[i];
            duration := task.duration_minutes * interval '1 minute';
            starts_at := public.rangkai_team_joint_first_start(task.available, duration, task.old_start, finishes[state+1]);
            if starts_at is null then continue; end if;
            ends_at := starts_at + duration;
            next_state := (state | (1 << (i-1))) + 1;
            candidate := plans[state+1] || jsonb_build_object(task.id::text, starts_at);
            if finishes[next_state] is null or ends_at < finishes[next_state]
                or (ends_at = finishes[next_state] and public.rangkai_team_joint_plan_better(exact_tasks, candidate, plans[next_state])) then
                finishes[next_state] := ends_at;
                plans[next_state] := candidate;
            end if;
        end loop;
    end loop;

    -- On large reports, fill the tail and keep the better of that plan and
    -- the original priority-first allocation of the whole report.
    if cardinality(p_tasks) > n then
        best := public.rangkai_team_joint_fill(p_tasks, best, p_start);
        baseline := public.rangkai_team_joint_fill(p_tasks, '{}'::jsonb, p_start);
        if public.rangkai_team_joint_plan_better(p_tasks, baseline, best) then return baseline; end if;
    end if;
    return best;
end;
$$;

create or replace function public.rangkai_team_report_options(p_team uuid, p_report uuid, p_from timestamptz, p_until timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    actual_role text := public.rangkai_team_role(p_team);
    reporter uuid;
    task public.rangkai_team_joint_task;
    tasks public.rangkai_team_joint_task[];
    search_start timestamptz := greatest(p_from, statement_timestamp());
    search_end timestamptz;
    duration interval;
    joint_gaps tstzmultirange;
    other_slots tstzmultirange;
    reserved tstzmultirange;
    recommendations jsonb;
    chosen_start timestamptz;
    best jsonb;
    options jsonb;
    individual jsonb;
    alternatives jsonb;
    longest bigint;
    exact_limit constant integer := 8;
    result jsonb := '[]'::jsonb;
begin
    perform public.rangkai_team_check_window(p_from, p_until);
    select reporter_id into reporter from public.team_unavailability where id = p_report and team_id = p_team;
    if not found then raise sqlstate 'PT404'; end if;
    if actual_role <> 'leader' and reporter <> auth.uid() then raise sqlstate 'PT403'; end if;

    select coalesce(array_agg(row(k.id, k.schedule_version, k.priority, k.due_at, k.duration_minutes,
        c.starts_at, public.rangkai_team_free_gaps(p_team, reporter, k.id, search_start,
            least(k.due_at, p_until), '{}'::tstzmultirange))::public.rangkai_team_joint_task
        order by k.priority desc, k.due_at, k.id), '{}'::public.rangkai_team_joint_task[])
    into tasks
    from public.team_unavailability_tasks u join public.team_tasks k on k.id = u.task_id
    join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = reporter
    where u.report_id = p_report and u.resolved_at is null and k.work_status <> 'done' and k.cancelled_at is null
        and not exists (select 1 from public.team_schedule_proposals p where p.task_id = k.id and p.status = 'pending')
        and k.assignee_id = reporter and k.schedule_version = u.schedule_version and k.duration_minutes is not null;

    recommendations := public.rangkai_team_joint_allocate(tasks, search_start, exact_limit);
    reserved := public.rangkai_team_joint_plan_ranges(tasks, recommendations);

    foreach task in array tasks loop
        search_end := least(task.due_at, p_until);
        duration := task.duration_minutes * interval '1 minute';
        chosen_start := (recommendations->>task.id::text)::timestamptz;
        other_slots := reserved;
        best := null;
        if chosen_start is not null then
            other_slots := reserved - tstzmultirange(tstzrange(chosen_start, chosen_start + duration, '[)'));
            best := jsonb_build_object('starts_at', chosen_start, 'ends_at', chosen_start + duration,
                'slack_minutes', floor(extract(epoch from (task.due_at - chosen_start - duration)) / 60));
        end if;
        joint_gaps := task.available - other_slots;
        options := public.rangkai_team_gap_options(joint_gaps, duration, task.old_start, task.due_at);
        if best is not null then
            options := jsonb_build_array(best) || coalesce((
                select jsonb_agg(choice order by position) from (
                    select choice, position from jsonb_array_elements(options) with ordinality o(choice, position)
                    where (choice->>'starts_at')::timestamptz <> chosen_start order by position limit 2
                ) extras
            ), '[]'::jsonb);
        end if;
        select coalesce(jsonb_agg(choice || jsonb_build_object('joint_compatible',
            not (tstzmultirange(tstzrange((choice->>'starts_at')::timestamptz,
                (choice->>'ends_at')::timestamptz, '[)')) && other_slots)) order by position), '[]'::jsonb)
        into individual from jsonb_array_elements(
            public.rangkai_team_gap_options(task.available, duration, task.old_start, task.due_at)
        ) with ordinality standalone(choice, position);
        select coalesce(max(floor(extract(epoch from (upper(gap) - lower(gap))) / 60)), 0)
        into longest from unnest(joint_gaps) gap;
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
            'task_id', task.id, 'version', task.schedule_version, 'candidates', options, 'recommended', best,
            'individual_candidates', individual, 'search_limited', cardinality(tasks) > exact_limit,
            'unplaced_reason', case when best is null then
                case when jsonb_array_length(individual) > 0 then 'competes_for_slot' else 'no_available_slot' end end,
            'checked_window', case when search_start < search_end then
                jsonb_build_object('starts_at', search_start, 'ends_at', search_end) end,
            'longest_minutes', longest, 'alternatives', alternatives));
    end loop;
    return result;
end;
$$;

revoke all on function public.rangkai_team_joint_first_start(tstzmultirange, interval, timestamptz, timestamptz),
    public.rangkai_team_joint_plan_ranges(public.rangkai_team_joint_task[], jsonb),
    public.rangkai_team_joint_plan_better(public.rangkai_team_joint_task[], jsonb, jsonb),
    public.rangkai_team_joint_fill(public.rangkai_team_joint_task[], jsonb, timestamptz),
    public.rangkai_team_joint_allocate(public.rangkai_team_joint_task[], timestamptz, integer)
    from public, anon, authenticated;

commit;
