begin;

alter type public.calendar_slot_kind add value 'team_task';

create table public.teams (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(btrim(name)) between 1 and 100),
    invite_code text not null unique default upper(left(replace(gen_random_uuid()::text, '-', ''), 12))
);

create table public.team_members (
    team_id uuid not null references public.teams on delete cascade,
    user_id uuid not null references public.profiles on delete cascade,
    role text not null check (role in ('leader', 'member')),
    primary key (team_id, user_id)
);
create unique index team_one_leader on public.team_members(team_id) where role = 'leader';
create index team_members_by_user on public.team_members(user_id);

create table public.team_tasks (
    id uuid primary key default gen_random_uuid(),
    team_id uuid not null,
    assignee_id uuid not null,
    title text not null check (char_length(btrim(title)) between 1 and 200),
    duration_minutes integer not null check (duration_minutes > 0),
    due_at timestamptz not null check (isfinite(due_at)),
    priority public.task_priority not null,
    foreign key (team_id, assignee_id) references public.team_members on delete cascade
);
create index team_tasks_by_team on public.team_tasks(team_id);

create table public.team_schedule_proposals (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.team_tasks on delete cascade,
    proposer_id uuid not null references public.profiles on delete cascade,
    old_starts_at timestamptz,
    old_ends_at timestamptz,
    starts_at timestamptz not null,
    ends_at timestamptz not null,
    status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'conflict')),
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    decided_by uuid references public.profiles on delete set null,
    check (isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at)
);
create unique index team_one_pending_proposal on public.team_schedule_proposals(task_id) where status = 'pending';
create index team_proposals_by_task on public.team_schedule_proposals(task_id, created_at);

alter table public.calendar_slots add column team_task_id uuid unique references public.team_tasks on delete cascade,
    add constraint calendar_slots_team_task_link check ((kind::text = 'team_task') = (team_task_id is not null));

alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_tasks enable row level security;
alter table public.team_schedule_proposals enable row level security;
revoke all on public.teams, public.team_members, public.team_tasks, public.team_schedule_proposals from public, anon, authenticated;

-- Membership and private tables are available only through the scoped RPCs.
create function public.rangkai_team_role(p_team uuid, p_leader boolean default false)
returns text language plpgsql stable set search_path = '' as $$
declare actual_role text;
begin
    select role into actual_role from public.team_members where team_id = p_team and user_id = auth.uid();
    if actual_role is null or (p_leader and actual_role <> 'leader') then
        raise sqlstate 'PT403' using message = 'team_forbidden';
    end if;
    return actual_role;
end;
$$;

create function public.rangkai_team_list()
returns jsonb language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'role', m.role) order by t.name, t.id), '[]'::jsonb)
    from public.team_members m join public.teams t on t.id = m.team_id where m.user_id = auth.uid();
$$;

create function public.rangkai_team_detail(p_team uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actual_role text := public.rangkai_team_role(p_team);
begin
    return (select jsonb_build_object(
        'id', t.id, 'name', t.name, 'role', actual_role, 'user_id', auth.uid(),
        'invite_code', case when actual_role = 'leader' then t.invite_code end,
        'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'role', m.role, 'name', p.display_name)
                              order by m.role, p.display_name, m.user_id)
                    from public.team_members m join public.profiles p on p.id = m.user_id where m.team_id = p_team),
        'tasks', (select coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object(
                      'slot', case when c.id is not null then jsonb_build_object('starts_at', c.starts_at, 'ends_at', c.ends_at) end,
                      'proposals', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id), '[]'::jsonb)
                                    from public.team_schedule_proposals s where s.task_id = k.id)
                  ) order by k.priority desc, k.due_at, k.id), '[]'::jsonb)
                  from public.team_tasks k left join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = k.assignee_id
                  where k.team_id = p_team)
    ) from public.teams t where t.id = p_team);
end;
$$;

create function public.rangkai_team_create(p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare team uuid;
begin
    if not exists (select 1 from public.profiles where id = auth.uid()) then raise sqlstate 'PT403'; end if;
    insert into public.teams(name) values (btrim(p_name)) returning id into team;
    insert into public.team_members values(team, auth.uid(), 'leader');
    return team;
end;
$$;

create function public.rangkai_team_join(p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare team uuid;
begin
    if not exists (select 1 from public.profiles where id = auth.uid()) then raise sqlstate 'PT403'; end if;
    select id into team from public.teams where invite_code = upper(btrim(p_code));
    if not found then raise sqlstate 'PT404' using message = 'unknown_invite'; end if;
    insert into public.team_members values(team, auth.uid(), 'member') on conflict do nothing;
    return team;
end;
$$;

create function public.rangkai_team_assign(p_team uuid, p_assignee uuid, p_title text, p_duration integer,
    p_due timestamptz, p_priority public.task_priority)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task uuid;
begin
    perform public.rangkai_team_role(p_team, true);
    if not exists (select 1 from public.team_members where team_id = p_team and user_id = p_assignee and role = 'member') then
        raise sqlstate 'PT422' using message = 'invalid_assignee';
    end if;
    insert into public.team_tasks(team_id, assignee_id, title, duration_minutes, due_at, priority)
    values(p_team, p_assignee, btrim(p_title), p_duration, p_due, p_priority) returning id into task;
    return task;
end;
$$;

create function public.rangkai_team_propose(p_team uuid, p_task uuid, p_start timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; current_slot public.calendar_slots; proposal uuid; finishes timestamptz;
begin
    perform public.rangkai_team_role(p_team);
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found or task.assignee_id <> auth.uid() then raise sqlstate 'PT403'; end if;
    if p_start is null or not isfinite(p_start) then raise sqlstate 'PT422'; end if;
    finishes := p_start + task.duration_minutes * interval '1 minute';
    if finishes > task.due_at then raise sqlstate 'PT422' using message = 'team_deadline'; end if;
    select * into current_slot from public.calendar_slots where team_task_id = p_task and owner_id = task.assignee_id;
    if current_slot.starts_at is not distinct from p_start then raise sqlstate 'PT422' using message = 'same_team_slot'; end if;
    if exists (select 1 from public.calendar_slots c where c.owner_id = task.assignee_id
        and c.id is distinct from current_slot.id and c.starts_at < finishes and c.ends_at > p_start) then
        raise sqlstate 'PT409' using message = 'team_unavailable';
    end if;
    insert into public.team_schedule_proposals(task_id, proposer_id, old_starts_at, old_ends_at, starts_at, ends_at)
    values(p_task, auth.uid(), current_slot.starts_at, current_slot.ends_at, p_start, finishes) returning id into proposal;
    return proposal;
exception when unique_violation then
    raise sqlstate 'PT409' using message = 'pending_team_proposal';
end;
$$;

create function public.rangkai_team_decide(p_team uuid, p_proposal uuid, p_approve boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks; proposal public.team_schedule_proposals; current_slot public.calendar_slots; decision text;
begin
    perform public.rangkai_team_role(p_team, true);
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
        if current_slot.starts_at is distinct from proposal.old_starts_at or current_slot.ends_at is distinct from proposal.old_ends_at
            or proposal.proposer_id <> task.assignee_id or proposal.ends_at > task.due_at
            or proposal.ends_at - proposal.starts_at <> task.duration_minutes * interval '1 minute' then
            raise sqlstate 'PT409' using message = 'team_proposal_changed';
        end if;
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
    elsif p_approve is false then
        decision := 'rejected';
    else
        raise sqlstate 'PT422';
    end if;
    update public.team_schedule_proposals set status = decision, decided_at = now(), decided_by = auth.uid() where id = proposal.id;
    return decision;
end;
$$;

revoke all on function public.rangkai_team_role(uuid, boolean) from public, anon, authenticated;
revoke all on function public.rangkai_team_list(), public.rangkai_team_detail(uuid), public.rangkai_team_create(text),
    public.rangkai_team_join(text), public.rangkai_team_assign(uuid, uuid, text, integer, timestamptz, public.task_priority),
    public.rangkai_team_propose(uuid, uuid, timestamptz), public.rangkai_team_decide(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.rangkai_team_list(), public.rangkai_team_detail(uuid), public.rangkai_team_create(text),
    public.rangkai_team_join(text), public.rangkai_team_assign(uuid, uuid, text, integer, timestamptz, public.task_priority),
    public.rangkai_team_propose(uuid, uuid, timestamptz), public.rangkai_team_decide(uuid, uuid, boolean) to authenticated;

commit;
