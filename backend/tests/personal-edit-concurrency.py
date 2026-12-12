"""Run the Personal edit race against a disposable native PostgreSQL cluster."""

import os
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep


MIGRATIONS = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
OWNER = "00000000-0000-0000-0000-000000000001"
OTHER = "00000000-0000-0000-0000-000000000002"
TASK = "00000000-0000-0000-0000-000000000010"
CREATION_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def run_regression(bin_dir: Path, work: Path) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = dict(os.environ, PGOPTIONS="-c statement_timeout=15000")
    data = work / "cluster"

    def command(name, *args):
        suffix = ".exe" if os.name == "nt" else ""
        return [str(bin_dir / (name + suffix)), *map(str, args)]

    def run(name, *args):
        return subprocess.run(command(name, *args), env=env, text=True, capture_output=True,
                              check=True, creationflags=CREATION_FLAGS, timeout=40)

    psql = ("-X", "-qAt", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", "postgres",
            "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose")

    def query(sql):
        return run("psql", *psql, "-c", sql).stdout.strip()

    def as_account(account):
        return f"set local role authenticated; select set_config('request.jwt.claim.sub', '{account}', true);"

    edit = f"select title from public.rangkai_personal_edit_task('{TASK}', 'Edited', 90, null, 'high', 1);"
    save = (
        f"select public.save_personal_task_schedule('{TASK}', jsonb_build_array(jsonb_build_object("
        "'starts_at', (current_date + 7) + time '08:00', 'ends_at', (current_date + 7) + time '09:00')));"
    )

    def race(first, second, expected_code):
        with subprocess.Popen(command("psql", *psql), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, creationflags=CREATION_FLAGS) as holder:
            holder.stdin.write(f"begin; {as_account(OWNER)} {first}\n\\echo LOCK_ACQUIRED\n")
            holder.stdin.flush()
            while True:
                line = holder.stdout.readline()
                if not line or line.startswith("ERROR"):
                    raise AssertionError(f"First transaction failed: {line}")
                if line.strip() == "LOCK_ACQUIRED":
                    break
            with subprocess.Popen(command("psql", *psql, "-c", f"begin; {as_account(OWNER)} {second} commit;"),
                                  env=dict(env, PGAPPNAME="rangkai-race-waiter"), stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, creationflags=CREATION_FLAGS) as waiter:
                try:
                    deadline = monotonic() + 7
                    while query("select count(*) from pg_stat_activity where application_name = 'rangkai-race-waiter'"
                                " and wait_event_type = 'Lock'") != "1":
                        if waiter.poll() is not None or monotonic() > deadline:
                            raise AssertionError("Second transaction did not wait on the task lock")
                        sleep(0.1)
                    holder.stdin.write("commit;\n\\quit\n")
                    holder.stdin.flush()
                    assert holder.wait(timeout=10) == 0
                    _, error = waiter.communicate(timeout=15)
                    assert waiter.returncode != 0 and expected_code in error, error
                finally:
                    for process in (holder, waiter):
                        if process.poll() is None:
                            process.kill()

    run("initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8")
    log = work / "server.log"
    try:
        subprocess.run(command("pg_ctl", "-D", data, "-l", log, "-o", f"-h 127.0.0.1 -p {port}", "-w", "start"),
                       env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
                       creationflags=CREATION_FLAGS, timeout=30)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        if log.exists():
            print(log.read_text(errors="replace"), file=sys.stderr)
        raise
    try:
        query(f"""
            create role anon;
            create role authenticated;
            create schema auth;
            create table auth.users (id uuid primary key);
            create function auth.uid() returns uuid language sql stable
            as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
            grant usage on schema auth to authenticated;
            insert into auth.users values ('{OWNER}'), ('{OTHER}');
        """)
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            run("psql", *psql, "-f", migration)
        query(f"insert into public.profiles(id, display_name) values ('{OWNER}', 'Owner'), ('{OTHER}', 'Other');")

        def reset():
            query(f"delete from public.personal_tasks where id = '{TASK}';"
                  f"insert into public.personal_tasks(id, owner_id, title, duration_minutes)"
                  f" values ('{TASK}', '{OWNER}', 'Original', 60);")

        reset()
        race(save, edit, "PT409")
        assert query(f"select t.title || ':' || count(s.id) from public.personal_tasks t left join public.calendar_slots s"
                     f" on s.personal_task_id = t.id where t.id = '{TASK}' group by t.title;") == "Original:1"
        reset()
        race(edit, save, "PT422")
        assert query(f"select t.title || ':' || count(s.id) from public.personal_tasks t left join public.calendar_slots s"
                     f" on s.personal_task_id = t.id where t.id = '{TASK}' group by t.title;") == "Edited:0"
        print("PASS authenticated two-connection races: save-first rejects edit, edit-first rejects stale slot")
    finally:
        run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="rangkai-postgres-") as tmp:
        try:
            run_regression(Path(sys.argv[1]), Path(tmp))
        except subprocess.CalledProcessError as error:
            print(error.stderr or error.stdout, file=sys.stderr)
            raise
