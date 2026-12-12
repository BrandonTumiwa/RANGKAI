begin;

alter table public.personal_tasks add column completed boolean not null default false;
grant update (completed) on public.personal_tasks to authenticated;

create function public.check_personal_slot_start()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if new.kind <> 'personal_task' then
        return new;
    end if;
    if tg_op = 'UPDATE' then
        if new.starts_at is not distinct from old.starts_at and new.ends_at is not distinct from old.ends_at then
            return new;
        end if;
    end if;
    if new.starts_at < pg_catalog.clock_timestamp() then
        raise sqlstate 'PT409' using message = 'slot_expired';
    end if;
    if exists (select 1 from public.personal_tasks where id = new.personal_task_id and completed) then
        raise sqlstate 'PT409' using message = 'personal_task_completed';
    end if;
    return new;
end;
$$;

-- The schedule RPC has already locked the task. A failed insert or move
-- rolls back with its transaction, and idempotent replays do not write slots.
create trigger calendar_slots_check_personal_start
before insert or update of starts_at, ends_at on public.calendar_slots
for each row execute function public.check_personal_slot_start();

revoke all on function public.check_personal_slot_start() from public, anon, authenticated;

commit;
