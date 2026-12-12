begin;

alter table public.team_tasks
    add column description text not null default '' check (char_length(description) <= 2000),
    add column has_progress_history boolean not null default false;

update public.team_tasks k set has_progress_history = true
where k.work_status <> 'not_started'
    or exists (select 1 from public.team_task_checklist i where i.task_id = k.id);

create function public.rangkai_team_record_work_status()
returns trigger language plpgsql set search_path = '' as $$
begin
    new.has_progress_history := true;
    return new;
end;
$$;

create trigger team_tasks_record_work_status
before update of work_status on public.team_tasks
for each row when (old.work_status is distinct from new.work_status)
execute function public.rangkai_team_record_work_status();

create function public.rangkai_team_record_checklist()
returns trigger language plpgsql set search_path = '' as $$
begin
    update public.team_tasks set has_progress_history = true
    where id = new.task_id and not has_progress_history;
    return new;
end;
$$;

create trigger team_checklist_record_progress
after insert on public.team_task_checklist
for each row execute function public.rangkai_team_record_checklist();

-- Match the original creation after title edits. After deletion keep only the request ID and team.
create table public.team_task_assignment_receipts (
    id uuid primary key,
    team_id uuid not null references public.teams on delete cascade,
    payload_hash bytea
);
create index team_task_assignment_receipts_by_team on public.team_task_assignment_receipts(team_id);
alter table public.team_task_assignment_receipts enable row level security;
revoke all on public.team_task_assignment_receipts from public, anon, authenticated;

create function public.rangkai_team_assignment_hash(p_assignee uuid, p_title text, p_duration integer,
    p_due timestamptz, p_priority public.task_priority)
returns bytea language sql immutable set search_path = '' as $$
    select sha256(convert_to(jsonb_build_array(p_assignee, btrim(p_title), p_duration,
        extract(epoch from p_due), p_priority)::text, 'UTF8'));
$$;

insert into public.team_task_assignment_receipts(id, team_id, payload_hash)
select id, team_id, public.rangkai_team_assignment_hash(assignee_id, title, duration_minutes, due_at, priority)
from public.team_tasks;

create or replace function public.rangkai_team_assign(p_team uuid, p_assignee uuid, p_title text, p_duration integer,
    p_due timestamptz, p_priority public.task_priority, p_request uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    requested_id uuid := coalesce(p_request, gen_random_uuid());
    requested_hash bytea := public.rangkai_team_assignment_hash(p_assignee, p_title, p_duration, p_due, p_priority);
    saved_hash bytea;
begin
    perform public.rangkai_team_role(p_team, true);
    if not exists (select 1 from public.team_members where team_id = p_team and user_id = p_assignee and role = 'member') then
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

create function public.rangkai_team_edit_task(p_team uuid, p_task uuid, p_title text, p_description text)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.rangkai_team_role(p_team, true);
    if p_title is null or char_length(btrim(p_title)) not between 1 and 200 or p_title !~ '[^[:space:]]'
        or p_description is null or char_length(p_description) > 2000 then
        raise sqlstate 'PT422' using message = 'team_task_invalid_text';
    end if;
    update public.team_tasks set title = btrim(p_title), description = btrim(p_description)
    where id = p_task and team_id = p_team;
    if not found then raise sqlstate 'PT404'; end if;
    -- Calendar cards for the assignee use a copy of the title.
    update public.calendar_slots set title = btrim(p_title) where team_task_id = p_task;
end;
$$;

create function public.rangkai_team_delete_task(p_team uuid, p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare task public.team_tasks;
begin
    perform public.rangkai_team_role(p_team, true);
    -- Proposal, approval and progress RPCs all take this task lock before writing.
    select * into task from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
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

revoke all on function public.rangkai_team_record_work_status(), public.rangkai_team_record_checklist(),
    public.rangkai_team_assignment_hash(uuid, text, integer, timestamptz, public.task_priority),
    public.rangkai_team_edit_task(uuid, uuid, text, text), public.rangkai_team_delete_task(uuid, uuid)
    from public, anon, authenticated;
grant execute on function public.rangkai_team_edit_task(uuid, uuid, text, text),
    public.rangkai_team_delete_task(uuid, uuid) to authenticated;

commit;
