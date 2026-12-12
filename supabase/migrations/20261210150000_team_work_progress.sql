begin;

alter table public.teams add column project_note text not null default ''
    check (char_length(project_note) <= 4000);
alter table public.team_tasks add column work_status text not null default 'not_started'
    check (work_status in ('not_started', 'in_progress', 'done'));

create table public.team_task_checklist (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.team_tasks on delete cascade,
    title text not null check (char_length(btrim(title)) between 1 and 200),
    completed boolean not null default false,
    created_at timestamptz not null default now()
);
create index team_task_checklist_by_task on public.team_task_checklist(task_id, created_at, id);
alter table public.team_task_checklist enable row level security;
revoke all on public.team_task_checklist from public, anon, authenticated;

create or replace function public.rangkai_team_detail(p_team uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actual_role text := public.rangkai_team_role(p_team);
begin
    return (select jsonb_build_object(
        'id', t.id, 'name', t.name, 'role', actual_role, 'user_id', auth.uid(), 'project_note', t.project_note,
        'invite_code', case when actual_role = 'leader' then t.invite_code end,
        'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'role', m.role, 'name', p.display_name)
                              order by m.role, p.display_name, m.user_id)
                    from public.team_members m join public.profiles p on p.id = m.user_id where m.team_id = p_team),
        'tasks', (select coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object(
                      'slot', case when c.id is not null then jsonb_build_object('starts_at', c.starts_at, 'ends_at', c.ends_at) end,
                      'proposals', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id), '[]'::jsonb)
                                    from public.team_schedule_proposals s where s.task_id = k.id),
                      'checklist', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title, 'completed', i.completed)
                                                  order by i.created_at, i.id), '[]'::jsonb)
                                    from public.team_task_checklist i where i.task_id = k.id)
                  ) order by k.priority desc, k.due_at, k.id), '[]'::jsonb)
                  from public.team_tasks k left join public.calendar_slots c on c.team_task_id = k.id and c.owner_id = k.assignee_id
                  where k.team_id = p_team)
    ) from public.teams t where t.id = p_team);
end;
$$;

create function public.rangkai_team_note(p_team uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.rangkai_team_role(p_team, true);
    if p_note is null or char_length(p_note) > 4000 then raise sqlstate 'PT422'; end if;
    update public.teams set project_note = btrim(p_note) where id = p_team;
end;
$$;

-- Editors are the leader of the requested team and the current assignee only.
create function public.rangkai_team_lock_editable_task(p_team uuid, p_task uuid)
returns void language plpgsql set search_path = '' as $$
declare actual_role text := public.rangkai_team_role(p_team); assigned uuid;
begin
    select assignee_id into assigned from public.team_tasks where id = p_task and team_id = p_team for update;
    if not found then raise sqlstate 'PT404'; end if;
    if actual_role <> 'leader' and assigned is distinct from auth.uid() then raise sqlstate 'PT403'; end if;
end;
$$;

create function public.rangkai_team_status(p_team uuid, p_task uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.rangkai_team_lock_editable_task(p_team, p_task);
    if p_status is null or p_status not in ('not_started', 'in_progress', 'done') then raise sqlstate 'PT422'; end if;
    update public.team_tasks set work_status = p_status where id = p_task;
end;
$$;

create function public.rangkai_team_checklist(p_team uuid, p_task uuid, p_item uuid, p_title text,
    p_completed boolean, p_remove boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.rangkai_team_lock_editable_task(p_team, p_task);
    if p_title is not null and char_length(btrim(p_title)) not between 1 and 200 then raise sqlstate 'PT422'; end if;
    if p_remove is true then
        delete from public.team_task_checklist where id = p_item and task_id = p_task;
    elsif p_item is null then
        if p_title is null then raise sqlstate 'PT422'; end if;
        insert into public.team_task_checklist(task_id, title, completed)
        values (p_task, btrim(p_title), coalesce(p_completed, false));
    else
        if p_title is null and p_completed is null then raise sqlstate 'PT422'; end if;
        update public.team_task_checklist
        set title = coalesce(btrim(p_title), title), completed = coalesce(p_completed, completed)
        where id = p_item and task_id = p_task;
    end if;
    if not found then raise sqlstate 'PT404'; end if;
end;
$$;

revoke all on function public.rangkai_team_lock_editable_task(uuid, uuid) from public, anon, authenticated;
revoke all on function public.rangkai_team_note(uuid, text), public.rangkai_team_status(uuid, uuid, text),
    public.rangkai_team_checklist(uuid, uuid, uuid, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.rangkai_team_note(uuid, text), public.rangkai_team_status(uuid, uuid, text),
    public.rangkai_team_checklist(uuid, uuid, uuid, text, boolean, boolean) to authenticated;

commit;
