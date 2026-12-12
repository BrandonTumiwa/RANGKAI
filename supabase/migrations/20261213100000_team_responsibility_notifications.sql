begin;

alter table public.team_notifications
    drop constraint team_notifications_kind_check,
    drop constraint team_notifications_status_check,
    add constraint team_notifications_kind_check
        check (kind in ('schedule', 'replacement', 'deadline', 'assignment', 'task_cancelled')),
    add constraint team_notifications_status_check
        check (status in ('pending', 'approved', 'rejected', 'conflict', 'cancelled', 'closed', 'assigned'));

-- Assignment retries reuse an existing task. Cancellation retries leave
-- cancelled_at unchanged. Only the committed task transition emits an event.
create function public.rangkai_team_notify_responsibility()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    event_kind text;
    event_status text;
begin
    if tg_op = 'INSERT' then
        if new.cancelled_at is not null or new.work_status = 'done' then return new; end if;
        event_kind := 'assignment';
        event_status := 'assigned';
    else
        if old.cancelled_at is not null or new.cancelled_at is null or old.work_status = 'done' then
            return new;
        end if;
        event_kind := 'task_cancelled';
        event_status := 'cancelled';
    end if;

    insert into public.team_notifications(team_id, recipient_id, task_id, source_id, kind, status)
    values (new.team_id, new.assignee_id, new.id, new.id, event_kind, event_status)
    on conflict (recipient_id, kind, source_id, status) do nothing;
    return new;
end;
$$;

create trigger team_task_responsibility_notification
after insert or update of cancelled_at on public.team_tasks
for each row execute function public.rangkai_team_notify_responsibility();

revoke all on function public.rangkai_team_notify_responsibility() from public, anon, authenticated;

create or replace function public.rangkai_team_notify_decision()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    team uuid;
    task_cancelled_at timestamptz;
    recipient uuid;
    event_kind text;
begin
    if tg_op = 'INSERT' then
        if new.status <> 'pending' then return new; end if;
    elsif old.status <> 'pending' or new.status = 'pending' then
        return new;
    end if;

    select team_id, cancelled_at into team, task_cancelled_at from public.team_tasks where id = new.task_id;
    -- The task-level cancellation notice covers the pending requests that
    -- the cancellation closes. Other proposal and extension outcomes stay separate.
    if task_cancelled_at is not null and new.status in ('cancelled', 'closed') then
        return new;
    end if;

    if tg_table_name = 'team_deadline_requests' then
        event_kind := 'deadline';
        recipient := new.requester_id;
    else
        event_kind := case when new.old_starts_at is null then 'schedule' else 'replacement' end;
        recipient := new.proposer_id;
    end if;

    if new.status = 'pending' then
        select user_id into recipient from public.team_members where team_id = team and role = 'leader';
    end if;
    insert into public.team_notifications(team_id, recipient_id, task_id, source_id, kind, status)
    select team, recipient, new.task_id, new.id, event_kind, new.status
    from public.team_members where team_id = team and user_id = recipient
    on conflict (recipient_id, kind, source_id, status) do nothing;
    return new;
end;
$$;

commit;
