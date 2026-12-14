begin;

create or replace function public.rangkai_team_delete_task(p_team uuid, p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.rangkai_team_role(p_team, true);

    -- DELETE locks the same task row as proposal and approval RPCs. The FK
    -- cascades remove its slot, proposals, extensions, checklist, impacts
    -- and notifications in this transaction, including any just-approved slot.
    delete from public.team_tasks where id = p_task and team_id = p_team;
    if not found then raise sqlstate 'PT404'; end if;

    -- A retry of the original assignment must never recreate the deleted task.
    update public.team_task_assignment_receipts set payload_hash = null
    where id = p_task and team_id = p_team;
end;
$$;

commit;
