from datetime import date, datetime, time
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from assistant import AssistantUnavailable, ScheduleIntent
from main import FixedAgenda, PersonalTask, app
from scheduling import WIB
from test_daily_plan import activity


class DraftEditor(TestCase):
    day = date(2026, 12, 12)
    headers = {"Authorization": "Bearer account-a"}

    def at(self, hour):
        return datetime.combine(self.day, time(hour), WIB)

    def setUp(self):
        fixed_now = self.at(9)

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now.astimezone(tz)

        self.task = PersonalTask(id="c1000000-0000-0000-0000-000000000001", title="Revisi slide",
                                 duration_minutes=60, due_at=self.at(20), priority="high")
        self.agenda = FixedAgenda(id="d1000000-0000-0000-0000-000000000001", title="Rapat",
                                  starts_at=self.at(16), ends_at=self.at(17))
        self.enterContext(patch("main.datetime", Clock))
        self.enterContext(patch("main.list_personal_tasks", return_value=[self.task]))
        self.enterContext(patch("main.list_scheduled_task_slots", return_value=[]))
        self.read_calendar = self.enterContext(patch("main.list_supabase_rows", return_value=[self.agenda]))
        self.client = self.enterContext(TestClient(app))

    def intent(self, activities, **changes):
        fields = dict(intent="daily_plan", ambiguity="duration", task_title=None, date_kind="today",
                      start_date=None, end_date=None, available_from="15:00", available_until="21:00",
                      time_bounds="availability", duration_minutes=None, session_count=None,
                      daily_activities=activities, wants_break=None, break_minutes=None)
        return ScheduleIntent(**(fields | changes))

    def extract(self, intent, message="Susun rencana"):
        with patch("main.interpret_request", return_value=intent):
            response = self.client.post("/api/personal-assistant", headers=self.headers,
                                        json={"message": message, "draft_only": True})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["daily_plan"])
        self.read_calendar.assert_not_called()
        return response.json()["draft"]

    def plan(self, draft):
        with patch("main.interpret_request", side_effect=AssertionError("Planner used the model")), \
             patch("main.interpret_follow_up", side_effect=AssertionError("Planner used the model")), \
             patch("main.request_supabase", side_effect=AssertionError("Planner wrote to Supabase")):
            response = self.client.post("/api/personal-assistant/plan", headers=self.headers, json=draft)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_three_missing_durations_are_editable(self):
        draft = self.extract(self.intent([
            activity("Beli alat tulis", "optional", None),
            activity("Latihan presentasi", "task", None, preferred_from="18:00"),
            activity("Rangkuman", "task", None),
        ]))
        self.assertEqual([row["duration_minutes"] for row in draft["activities"]], [None, None, None])
        self.assertIsNone(self.plan(draft)["daily_plan"])
        for row, minutes in zip(draft["activities"], [30, 60, 45], strict=True):
            row["duration_minutes"] = minutes
        result = self.plan(draft)
        self.assertEqual(len(result["daily_plan"]["scheduled"]), 4)
        self.assertEqual(result["draft"]["activities"][1]["preferred_from"], "18:00")
        self.assertTrue(all(not row["can_save"] for row in result["daily_plan"]["scheduled"]))

    def test_greeting_asks_for_an_activity_without_opening_a_draft(self):
        intent = self.intent([], intent="clarify", ambiguity="request", date_kind=None,
                             available_from=None, available_until=None)
        with patch("main.interpret_request", return_value=intent) as parse:
            response = self.client.post("/api/personal-assistant", headers=self.headers,
                                        json={"message": "hi", "draft_only": True})
        parse.assert_called_once_with("hi")
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertIsNone(result["draft"])
        self.assertIsNone(result["daily_plan"])
        self.assertIn("Contoh", result["message"])
        self.assertIn("kegiatan", result["message"].lower())
        self.read_calendar.assert_not_called()

    def test_complete_request_and_follow_up_keep_editable_activity(self):
        draft = self.extract(self.intent([activity("Belanja", "optional", 30)]),
                             "Atur waktu belanja 30 menit dari jam 15:00 sampai 21:00.")
        with patch("main.interpret_follow_up", side_effect=AssertionError("Correction should be parsed locally")):
            response = self.client.post("/api/personal-assistant", headers=self.headers, json={
                "message": "Ubah durasi belanja jadi 90 menit",
                "draft_only": True,
                "draft": draft,
            })
        self.assertEqual(response.status_code, 200, response.text)
        updated = response.json()["draft"]
        self.assertEqual(updated["available_from"], "15:00:00")
        self.assertEqual(updated["available_until"], "21:00:00")
        self.assertEqual(updated["activities"][0]["duration_minutes"], 90)
        self.assertIsNone(response.json()["daily_plan"])

    def test_general_request_can_build_a_draft_from_account_tasks(self):
        draft = self.extract(self.intent([], ambiguity="time", available_from=None, available_until=None),
                             "Hari ini enaknya ngapain dulu?")
        self.assertEqual([item["title"] for item in draft["activities"]], [self.task.title])

    def test_add_missed_activity_and_edit_a_stored_duration(self):
        draft = self.extract(self.intent([activity("Revisi slide", "task", 30)]))
        self.assertEqual(draft["activities"][0]["duration_minutes"], 60)
        draft["activities"].append(activity("Tambahan sendiri", "required", 30).model_dump())
        result = self.plan(draft)
        rows = {row["title"]: row for row in result["daily_plan"]["scheduled"]}
        self.assertTrue(rows["Rapat"]["is_saved"])
        self.assertTrue(rows["Revisi slide"]["can_save"])
        self.assertIsNone(rows["Tambahan sendiri"]["task_id"])
        for row in (rows["Revisi slide"], rows["Tambahan sendiri"]):
            start, end = (datetime.fromisoformat(row[key]) for key in ("starts_at", "ends_at"))
            self.assertTrue(end <= self.agenda.starts_at or start >= self.agenda.ends_at)

        result["draft"]["activities"][0]["duration_minutes"] = 45
        revised = self.plan(result["draft"])
        row = next(row for row in revised["daily_plan"]["scheduled"] if row["title"] == "Revisi slide")
        self.assertFalse(row["can_save"])
        self.assertEqual(row["duration_source"], "draft_estimate")
        self.assertEqual(revised["draft"]["activities"][1]["duration_minutes"], 30)
        self.assertEqual(revised["draft"]["available_from"], "15:00:00")

    def test_valid_fields_survive_partial_extraction(self):
        draft = self.extract(self.intent([activity("Belanja", "optional", 30)], available_from="tidak valid"))
        self.assertEqual(draft["available_until"], "21:00:00")
        self.assertEqual(draft["activities"][0]["duration_minutes"], 30)
        self.assertIsNone(draft["available_from"])

    def test_choose_one_day_without_losing_activities(self):
        titles = ["Beli kebutuhan rumah", "Cuci mobil", "Makan keluarga"]
        draft = self.extract(
            self.intent([activity(title, "task", None) for title in titles],
                        date_kind="explicit", start_date="2026-12-15", end_date="2026-12-16"),
            "Selasa dan Rabu 15–16 Desember, saya perlu beli kebutuhan rumah, cuci mobil, dan makan keluarga",
        )
        self.assertEqual(draft["date_choices"], ["2026-12-15", "2026-12-16"])
        self.assertTrue(draft["needs_date_choice"])
        rejected = self.client.post("/api/personal-assistant/plan", headers=self.headers, json=draft)
        self.assertEqual(rejected.status_code, 422)
        self.read_calendar.assert_not_called()
        draft.update(date="2026-12-16", needs_date_choice=False, date_choices=[])
        for row, minutes in zip(draft["activities"], [240, 90, 30], strict=True):
            row["duration_minutes"] = minutes
        self.read_calendar.return_value = []
        result = self.plan(draft)
        self.assertEqual(result["daily_plan"]["date"], "2026-12-16")
        self.assertEqual([row["title"] for row in result["draft"]["activities"]], titles)
        self.assertEqual([row["duration_minutes"] for row in result["draft"]["activities"]], [240, 90, 30])
        scheduled = result["daily_plan"]["scheduled"]
        self.assertCountEqual([row["title"] for row in scheduled], titles)
        self.assertTrue(all(row["task_id"] is None and not row["can_save"] for row in scheduled))

    def test_discrete_dates_do_not_offer_days_between_them(self):
        draft = self.extract(self.intent([activity("Belanja", "task", 30)], date_kind="explicit",
                                         daily_dates=["2026-12-15", "2026-12-18"]))
        self.assertEqual(draft["date_choices"], ["2026-12-15", "2026-12-18"])
        self.assertTrue(draft["needs_date_choice"])

    def test_priority_edit_changes_which_activities_fit_and_keeps_the_draft_value(self):
        draft = self.extract(self.intent([
            activity("Revisi slide", "task", 60, priority="low"),
            activity("Latihan", "optional", 60),
            activity("Rangkuman", "optional", 60, priority="low"),
        ], available_until="18:00"))
        self.assertEqual([item["priority"] for item in draft["activities"]], ["high", "medium", "low"])

        original = self.plan(draft)
        scheduled = lambda result: [(row["title"], row["priority"]) for row in result["daily_plan"]["scheduled"]
                                    if not row["is_saved"]]
        self.assertEqual(scheduled(original), [("Revisi slide", "high"), ("Latihan", "medium")])
        deferred = original["daily_plan"]["deferred"][0]
        self.assertEqual((deferred["title"], deferred["priority"]), ("Rangkuman", "low"))
        self.assertIn("berprioritas lebih tinggi", deferred["reason"])

        draft["activities"][2]["priority"] = "high"
        revised = self.plan(draft)
        self.assertEqual(scheduled(revised), [("Revisi slide", "high"), ("Rangkuman", "high")])
        self.assertEqual(revised["draft"]["activities"][2]["priority"], "high")
        self.assertEqual(revised["daily_plan"]["deferred"][0]["priority"], "medium")

        draft["activities"][0]["priority"] = "low"
        changed_stored_task = self.plan(draft)
        self.assertEqual(scheduled(changed_stored_task), [("Rangkuman", "high"), ("Latihan", "medium")])
        self.assertEqual(self.task.priority, "high")

    def test_infeasible_high_and_unknown_duration_have_distinct_reasons(self):
        activities = [activity("Latihan", "optional", 60, priority="high", available_until="15:30"),
                      activity("Baca", "optional", 60, priority="medium")]
        draft = self.extract(self.intent(activities, available_until="18:00"))
        result = self.plan(draft)
        item = result["daily_plan"]["deferred"][0]
        self.assertEqual(item["priority"], "high")
        self.assertIn("Tidak ada slot utuh 60 menit", item["reason"])
        self.assertIn("15:30", item["reason"])
        self.assertNotIn("prioritas", item["reason"])

        response = self.client.post("/api/personal-assistant/plan", headers=self.headers, json={
            **draft, "activities": [{**draft["activities"][0], "duration_minutes": None}],
        })
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["daily_plan"])
        self.assertIn("durasi", response.json()["message"])

    def test_general_hours_are_removed_without_removing_equal_explicit_hours(self):
        activities = [
            activity("Rangkuman", "optional", 60, available_from="15:00", available_until="17:00",
                     availability_source="general"),
            activity("Latihan", "optional", 60, available_from="15:00", available_until="17:00",
                     availability_source="activity"),
        ]
        draft = self.extract(self.intent(activities, available_until="17:00"))
        self.assertIsNone(draft["activities"][0]["available_from"])
        self.assertIsNone(draft["activities"][0]["available_until"])
        self.assertEqual(draft["activities"][1]["available_until"], "17:00")

        self.read_calendar.return_value = []
        first = self.plan(draft)["daily_plan"]
        self.assertEqual({row["title"]: row["has_time_constraint"] for row in first["scheduled"]},
                         {"Rangkuman": False, "Latihan": True})
        draft["available_from"] = "17:00"
        draft["available_until"] = "19:00"
        revised = self.plan(draft)["daily_plan"]
        self.assertEqual([row["title"] for row in revised["scheduled"]], ["Rangkuman"])
        self.assertEqual([row["title"] for row in revised["deferred"]], ["Latihan"])

    def test_manual_plan_after_provider_failure(self):
        for error, upstream, http in [("ConnectTimeout", None, 503), ("HTTPStatusError", 429, 429),
                                      ("InvalidResponse/ValueError", 200, 503)]:
            with self.subTest(error=error), patch("main.interpret_request", side_effect=AssistantUnavailable(error, upstream)):
                response = self.client.post("/api/personal-assistant", headers=self.headers,
                                            json={"message": "Susun rencana", "draft_only": True})
                self.assertEqual(response.status_code, http)
        result = self.plan({"date": self.day.isoformat(), "available_from": "15:00", "available_until": "21:00",
                            "activities": [activity("Isi sendiri", "task", 60).model_dump()]})
        self.assertIn("Isi sendiri", [row["title"] for row in result["daily_plan"]["scheduled"]])
