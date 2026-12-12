from datetime import date, datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo
import httpx

from fastapi.testclient import TestClient

from assistant import resolve_dates
from main import app, calendar_week_filters
from scheduling import DailyWindow, TimeSlot, find_sessions, wall_datetime
from test_assistant_diagnostics import ACCOUNT
from test_daily_plan import activity
from daily_plan import plan_day


class PersonalTimeZones(TestCase):
    def test_legacy_next_selects_saturday_when_friday_events_have_ended(self):
        items = [
            {"id": f"10000000-0000-0000-0000-00000000000{index}", "title": title, "kind": "fixed_agenda",
             "starts_at": f"2026-12-{day}T{start}:00+07:00", "ends_at": f"2026-12-{day}T{end}:00+07:00"}
            for index, title, day, start, end in (
                (1, "rapat", 11, "09:00", "11:00"), (2, "projek aol", 11, "19:00", "21:00"),
                (3, "rapat besok", 12, "09:00", "10:00"),
            )
        ]
        class FridayEvening(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime.fromisoformat("2026-12-11T22:00+07:00").astimezone(tz)

        def read_slots(method, table, token, params, **kwargs):
            after = datetime.fromisoformat(params["ends_at"][3:])
            remaining = [row for row in items if datetime.fromisoformat(row["ends_at"]) > after]
            return httpx.Response(200, json=remaining[:params["limit"]])

        with (
            TestClient(app) as client,
            patch("main.datetime", FridayEvening),
            patch("main.request_supabase", side_effect=read_slots),
        ):
            response = client.get("/api/personal-calendar/next", headers=ACCOUNT)
            self.assertEqual(response.json()["title"], "rapat besok")

    def test_home_upcoming_uses_next_local_day_in_active_zone(self):
        with TestClient(app) as client, patch("main.request_supabase", return_value=httpx.Response(200, json=[])) as request:
            for zone, start in (("Asia/Jakarta", "2026-12-11T17:00:00+00:00"),
                                ("Asia/Makassar", "2026-12-11T16:00:00+00:00")):
                response = client.get("/api/personal-calendar/next", headers=ACCOUNT,
                                      params={"from_date": "2026-12-12", "time_zone": zone})
                self.assertEqual(response.status_code, 200)
                params = request.call_args.args[3]
                self.assertEqual(params["starts_at"], f"gte.{start}")
                self.assertNotIn("kind", params)

    def test_bali_event_keeps_its_instant_and_can_change_display_day(self):
        bali = ZoneInfo("Asia/Makassar")
        jakarta = ZoneInfo("Asia/Jakarta")
        afternoon = datetime(2027, 1, 4, 16, tzinfo=bali)
        self.assertEqual(afternoon.astimezone(jakarta).hour, 15)
        near_midnight = datetime(2027, 1, 4, 0, 15, tzinfo=bali)
        self.assertEqual(near_midnight.astimezone(jakarta).date(), date(2027, 1, 3))
        wita = calendar_week_filters(date(2027, 1, 4), bali.key)
        wib = calendar_week_filters(date(2027, 1, 4), jakarta.key)
        self.assertGreater(near_midnight, datetime.fromisoformat(wita["ends_at"][3:]))
        self.assertLess(near_midnight, datetime.fromisoformat(wib["ends_at"][3:]))

    def test_search_sessions_fit_in_zone_and_keep_conflict_and_deadline_absolute(self):
        window = DailyWindow(start_date="2027-01-04", end_date="2027-01-06",
                             available_from="00:15", available_until="01:00", time_zone="Asia/Makassar")
        busy = [TimeSlot(starts_at="2027-01-03T23:15+07:00", ends_at="2027-01-03T23:30+07:00")]
        deadline = datetime.fromisoformat("2027-01-04T23:35+07:00")
        duration = timedelta(minutes=30)
        first, = find_sessions(window.intervals(), busy, duration, 2, deadline)
        self.assertEqual(first.starts_at, busy[0].ends_at)
        deadline += timedelta(minutes=10)
        first, second = find_sessions(window.intervals(), busy, duration, 2, deadline)
        zone = ZoneInfo(window.time_zone)
        self.assertNotEqual(first.starts_at.astimezone(zone).date(), second.starts_at.astimezone(zone).date())
        self.assertEqual(second.ends_at, deadline)

    def test_dst_wall_times_must_exist_and_duration_is_elapsed_time(self):
        zone = ZoneInfo("America/New_York")
        with self.assertRaises(ValueError):
            wall_datetime(date(2027, 3, 14), datetime.strptime("02:30", "%H:%M").time(), zone)
        with self.assertRaises(ValueError):
            wall_datetime(date(2027, 11, 7), datetime.strptime("01:30", "%H:%M").time(), zone)
        plan = plan_day(date(2027, 3, 14), "01:30", "03:30", [activity("Tugas", "task", 60)], [], time_zone=zone.key)
        task, = plan.scheduled
        self.assertEqual(task.ends_at.strftime("%H:%M"), "03:30")
        self.assertEqual(task.ends_at.astimezone(timezone.utc) - task.starts_at.astimezone(timezone.utc), timedelta(hours=1))

    def test_chat_uses_active_zone_and_explicit_zone_with_relative_date(self):
        instant = datetime.fromisoformat("2027-01-03T16:45+00:00")

        class Instant(datetime):
            @classmethod
            def now(cls, tz=None):
                return instant.astimezone(tz)

        from assistant import ScheduleIntent
        intent = ScheduleIntent(intent="daily_plan", ambiguity=None, task_title=None, date_kind="tomorrow", start_date=None,
                                end_date=None, available_from="15:00", available_until="16:00", time_bounds=None,
                                duration_minutes=None, session_count=None, daily_activities=[], wants_break=None, break_minutes=None)
        self.assertEqual(resolve_dates(intent, date(2027, 1, 4))[0], date(2027, 1, 5))
        with TestClient(app) as client, patch("main.datetime", Instant), patch("main.interpret_request", return_value=intent), \
            patch("main.list_personal_tasks", return_value=[]), patch("main.list_supabase_rows", return_value=[]):
            body = {"message": "Besok jam 15–16", "time_zone": "Asia/Makassar"}
            first = client.post("/api/personal-assistant", headers=ACCOUNT, json=body).json()
            self.assertEqual(first["draft"]["date"], "2027-01-05")
            body["message"] += " WIB"
            explicit = client.post("/api/personal-assistant", headers=ACCOUNT, json=body).json()
            self.assertEqual(explicit["daily_plan"]["time_zone"], "Asia/Jakarta")
            self.assertEqual(explicit["draft"]["date"], "2027-01-04")
            self.assertTrue(explicit["draft"]["time_zone_explicit"])
            revised = client.post("/api/personal-assistant", headers=ACCOUNT, json={
                "message": "Aku cuma sampai jam 8 malam", "draft": explicit["draft"], "time_zone": "Asia/Makassar",
            }).json()
            self.assertIn("15:00–20:00 WIB", revised["message"])
            self.assertEqual(revised["draft"]["date"], "2027-01-04")
