begin;

grant update (title, starts_at, ends_at), delete on public.calendar_slots to authenticated;

create policy calendar_slots_update_own_fixed_agenda
    on public.calendar_slots for update to authenticated
    using (owner_id = (select auth.uid()) and kind = 'fixed_agenda')
    with check (owner_id = (select auth.uid()) and kind = 'fixed_agenda');

create policy calendar_slots_delete_own_fixed_agenda
    on public.calendar_slots for delete to authenticated
    using (owner_id = (select auth.uid()) and kind = 'fixed_agenda');

commit;
