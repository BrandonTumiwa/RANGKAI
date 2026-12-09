begin;

alter table public.personal_tasks
    alter column due_at drop not null,
    add column session_count integer not null default 1,
    add constraint personal_tasks_session_count_positive check (session_count > 0);

comment on column public.personal_tasks.duration_minutes is
    'Duration in minutes of each session.';
comment on column public.personal_tasks.session_count is
    'Number of complete sessions on distinct WIB dates.';

grant insert (session_count), update (session_count)
    on table public.personal_tasks to authenticated;

commit;
