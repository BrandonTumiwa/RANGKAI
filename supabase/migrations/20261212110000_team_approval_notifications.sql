begin;

create table public.team_notifications (
    id uuid primary key default gen_random_uuid(),
    team_id uuid not null,
    recipient_id uuid not null,
    task_id uuid not null references public.team_tasks on delete cascade,
    source_id uuid not null,
    kind text not null check (kind in ('schedule', 'replacement', 'deadline')),
    status text not null check (status in ('pending', 'approved', 'rejected', 'conflict', 'cancelled', 'closed')),
    created_at timestamptz not null default clock_timestamp(),
    read_at timestamptz,
    foreign key (team_id, recipient_id) references public.team_members on delete cascade,
    unique (recipient_id, kind, source_id, status)
);
create index team_notifications_inbox on public.team_notifications(recipient_id, (read_at is null) desc, created_at desc, id desc);
create index team_notifications_task on public.team_notifications(task_id);
create index team_notifications_membership on public.team_notifications(team_id, recipient_id);
alter table public.team_notifications enable row level security;
revoke all on public.team_notifications from public, anon, authenticated;

-- Only persisted state transitions generate an event. This runs in the
-- transaction that owns the proposal/decision, including conflict outcomes.
create function public.rangkai_team_notify_decision()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    team uuid;
    recipient uuid;
    event_kind text;
begin
    if tg_op = 'INSERT' then
        if new.status <> 'pending' then return new; end if;
    elsif old.status <> 'pending' or new.status = 'pending' then
        return new;
    end if;

    select team_id into team from public.team_tasks where id = new.task_id;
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

create trigger team_schedule_proposal_notification
after insert or update of status on public.team_schedule_proposals
for each row execute function public.rangkai_team_notify_decision();

create trigger team_deadline_request_notification
after insert or update of status on public.team_deadline_requests
for each row execute function public.rangkai_team_notify_decision();

-- Keep the identity of a submitted attempt even after a leader decides it.
-- Otherwise a retry after a lost response could turn a rejection into a new request.
create table public.team_submission_receipts (
    actor_id uuid not null references public.profiles on delete cascade,
    request_id uuid not null,
    fingerprint bytea not null,
    source_id uuid,
    primary key (actor_id, request_id)
);
alter table public.team_submission_receipts enable row level security;
revoke all on public.team_submission_receipts from public, anon, authenticated;

create function public.rangkai_team_submit_once(
    p_team uuid, p_task uuid, p_request uuid, p_kind text, p_at timestamptz, p_version bigint, p_reason text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    input_hash bytea;
    receipt public.team_submission_receipts;
begin
    perform public.rangkai_team_role(p_team);
    if not exists (
        select 1 from public.team_tasks where id = p_task and team_id = p_team and assignee_id = actor
    ) then
        raise sqlstate 'PT403';
    end if;
    if p_request is null or p_kind is null or p_kind not in ('schedule', 'deadline') then
        raise sqlstate 'PT422';
    end if;
    input_hash := sha256(convert_to(jsonb_build_array(p_team, p_task, p_kind,
        extract(epoch from p_at), p_version, btrim(p_reason))::text, 'UTF8'));
    insert into public.team_submission_receipts(actor_id, request_id, fingerprint)
    values (actor, p_request, input_hash) on conflict (actor_id, request_id) do nothing;
    select * into receipt from public.team_submission_receipts
    where actor_id = actor and request_id = p_request for update;
    if receipt.fingerprint <> input_hash then
        raise sqlstate 'PT409' using message = 'team_submission_request_mismatch';
    end if;
    if receipt.source_id is not null then return receipt.source_id; end if;
    if p_kind = 'schedule' then
        receipt.source_id := public.rangkai_team_propose(p_team, p_task, p_at, p_version);
    else
        receipt.source_id := public.rangkai_team_request_deadline(p_team, p_task, p_at, p_reason);
    end if;
    update public.team_submission_receipts set source_id = receipt.source_id
    where actor_id = actor and request_id = p_request;
    return receipt.source_id;
end;
$$;

create function public.rangkai_team_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'unread_count', (select count(*) from public.team_notifications n where n.recipient_id = auth.uid() and n.read_at is null),
        'items', coalesce((
            select jsonb_agg(to_jsonb(item) order by (item.read_at is null) desc, item.created_at desc, item.id desc)
            from (
                select n.id, n.team_id, t.name as team_name, n.task_id, k.title as task_title,
                    n.source_id, n.kind, n.status, n.created_at, n.read_at
                from public.team_notifications n
                join public.team_tasks k on k.id = n.task_id
                join public.teams t on t.id = n.team_id
                where n.recipient_id = auth.uid()
                order by (n.read_at is null) desc, n.created_at desc, n.id desc
                limit 50
            ) item
        ), '[]'::jsonb)
    );
$$;

create function public.rangkai_team_read_notification(p_notification uuid)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare seen timestamptz;
begin
    update public.team_notifications
    set read_at = coalesce(read_at, clock_timestamp())
    where id = p_notification and recipient_id = auth.uid()
    returning read_at into seen;
    if not found then raise sqlstate 'PT404' using message = 'team_notification_not_found'; end if;
    return seen;
end;
$$;

revoke all on function public.rangkai_team_notify_decision(), public.rangkai_team_notifications(),
    public.rangkai_team_read_notification(uuid), public.rangkai_team_submit_once(uuid, uuid, uuid, text, timestamptz, bigint, text)
    from public, anon, authenticated;
grant execute on function public.rangkai_team_notifications(), public.rangkai_team_read_notification(uuid),
    public.rangkai_team_submit_once(uuid, uuid, uuid, text, timestamptz, bigint, text) to authenticated;

commit;
