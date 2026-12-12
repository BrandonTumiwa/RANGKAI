import os
from datetime import datetime, time
from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from assistant import ScheduleIntent
from main import app
from scheduling import WIB
from test_assistant_conversation import turn


ACCOUNT = {"Authorization": "Bearer synthetic-account-b-token"}
FIRST = "Hari ini enaknya ngapain dulu?"
SECOND = "Jam 3 sore sampai 9 malam."


class AssistantDiagnostics(TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch.dict(os.environ, {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
            "GROQ_API_KEY": "gsk_synthetic-test-key",
        }))
        day = datetime.now(WIB).date()
        self.task = dict(id="e1000000-0000-0000-0000-000000000001", title="Tugas privat uji",
                         duration_minutes=60, due_at=None, priority="high", session_count=1)
        self.calendar = dict(
            id="e1000000-0000-0000-0000-000000000002", title="Agenda privat uji",
            starts_at=datetime.combine(day, time(15), WIB).isoformat(),
            ends_at=datetime.combine(day, time(16), WIB).isoformat(),
        )
        self.links = httpx.Response(200, json=[])
        self.calendar_response = httpx.Response(200, json=[self.calendar])
        self.link_calls = 0
        self.responses = {}
        self.initial = ScheduleIntent(
            intent="daily_plan", ambiguity=None, task_title=None, date_kind="today",
            start_date=None, end_date=None, available_from=None, available_until=None,
            time_bounds=None, duration_minutes=None, session_count=None, daily_activities=None,
            wants_break=None, break_minutes=None,
        )
        self.enterContext(patch("main.send_upstream", side_effect=self.data_api))
        self.enterContext(patch("assistant.send_upstream", side_effect=self.groq))

    def data_api(self, method, url, *, params, headers, **kwargs):
        self.assertEqual(method, "GET")
        self.assertEqual(headers["Authorization"], ACCOUNT["Authorization"])
        if url.endswith("/profiles"):
            return httpx.Response(200, json=[{"display_name": "Akun B"}])
        if url.endswith("/personal_tasks"):
            return httpx.Response(200, json=[self.task])
        self.assertTrue(url.endswith("/calendar_slots"))
        if "personal_task_id" in params["select"]:
            self.link_calls += 1
            return self.links
        return self.calendar_response

    def groq(self, method, url, *, headers, json, **kwargs):
        text = json["messages"][1]["content"]
        request = httpx.Request("POST", url)
        failure = self.responses.pop(text, None)
        if failure == "timeout":
            raise httpx.ReadTimeout("sensitive response text", request=request)
        if failure == "connect":
            raise httpx.ConnectError("sensitive response text", request=request)
        if failure == "invalid":
            return httpx.Response(200, json={"choices": []}, request=request)
        if failure == "rate":
            return httpx.Response(429, json={"error": "sensitive response text"},
                                  headers={"retry-after": "7"}, request=request)
        result = self.initial if text == FIRST else turn(available_from="15:00", available_until="21:00")
        return httpx.Response(200, json={"choices": [{"message": {"content": result.model_dump_json()}}]},
                              request=request)

    def send(self, text, draft=None):
        return self.client.post("/api/personal-assistant", headers=ACCOUNT, json={"message": text, "draft": draft})

    def start(self):
        result = self.send(FIRST)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIn("Kamu senggang", result.json()["message"])
        return result.json()["draft"]

    def test_task_link_schema_missing_recovers_with_calendar_constraints(self):
        self.assertEqual(self.client.get("/api/profile", headers=ACCOUNT).status_code, 200)
        draft = self.start()
        self.assertEqual(self.link_calls, 0)
        cases = (
            ("42703", "column calendar_slots.personal_task_id does not exist"),
            ("22P02", 'invalid input value for enum calendar_slot_kind: "personal_task"'),
        )
        for code, message in cases:
            with self.subTest(code=code), self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
                self.links = httpx.Response(400, json={"code": code, "message": message})
                response = self.send(SECOND, draft)
                self.assertEqual(response.status_code, 200, response.text)
                result = response.json()
                self.assertEqual(result["draft"]["available_from"], "15:00:00")
                self.assertEqual(result["draft"]["available_until"], "21:00:00")
                saved, proposed = result["daily_plan"]["scheduled"]
                self.assertTrue(saved["is_saved"])
                self.assertEqual(saved["starts_at"], self.calendar["starts_at"])
                self.assertEqual(saved["ends_at"], self.calendar["ends_at"])
                self.assertEqual(proposed["title"], self.task["title"])
                self.assertEqual(proposed["starts_at"], saved["ends_at"])
                self.assertIn(f"upstream_status=400 upstream_code={code}", logs.output[0])
                self.assertIn("rangkai_recovered stage=supabase.scheduled_tasks", logs.output[1])
                self.assertNotIn(message, str(logs.output))
                self.assertNotIn(self.calendar["title"], str(logs.output))

    def test_other_supabase_errors_remain_502_with_safe_diagnostics(self):
        draft = self.start()
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            self.links = httpx.Response(400, json={"code": "42703", "message": "other_column with private data"})
            response = self.send(SECOND, draft)
            self.assertEqual(response.status_code, 502, response.text)
            self.assertIn("stage=supabase.scheduled_tasks error_type=HTTPStatusError upstream_status=400", logs.output[0])
            self.assertNotIn("private data", str(logs.output))

    def test_unreadable_calendar_stops_planning(self):
        draft = self.start()
        self.calendar_response = httpx.Response(200, json={"private": "calendar details"})
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            response = self.send(SECOND, draft)
        self.assertEqual(response.status_code, 502)
        self.assertEqual(self.link_calls, 0)
        self.assertIn("stage=supabase.calendar error_type=InvalidResponseShape upstream_status=200", logs.output[0])
        self.assertNotIn("calendar details", str(logs.output))

    def test_current_schema_excludes_tasks_with_saved_slots(self):
        self.links = httpx.Response(200, json=[{
            "id": self.calendar["id"], "personal_task_id": self.task["id"], "starts_at": self.calendar["starts_at"],
            "ends_at": self.calendar["ends_at"],
        }])
        task_list = self.client.get("/api/personal-tasks", headers=ACCOUNT).json()
        self.assertEqual(task_list[0]["scheduled_sessions"], 1)
        self.assertEqual(task_list[0]["first_scheduled_at"], self.calendar["starts_at"])
        response = self.send(SECOND, self.start())
        self.assertEqual(response.status_code, 200)
        scheduled = response.json()["daily_plan"]["scheduled"]
        self.assertEqual([record["title"] for record in scheduled], [self.calendar["title"]])
        self.assertTrue(scheduled[0]["is_saved"])
        self.assertEqual(scheduled[0]["priority"], "high")

    def test_groq_rate_limit_timeout_and_bad_response_have_distinct_diagnostics(self):
        draft = self.start()
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            self.responses[SECOND] = "rate"
            limited = self.send(SECOND, draft)
            self.assertEqual(limited.status_code, 429)
            self.assertEqual(limited.headers["Retry-After"], "7")
            self.assertIn("Tunggu 7 detik", limited.json()["detail"]["message"])
            self.assertEqual(self.send(SECOND, draft).status_code, 200)

            self.responses[SECOND] = "timeout"
            self.assertEqual(self.send(SECOND, draft).status_code, 503)
            self.responses[SECOND] = "invalid"
            self.assertEqual(self.send(SECOND, draft).status_code, 503)
        captured = "\n".join(logs.output)
        self.assertIn("stage=groq.follow_up error_type=HTTPStatusError upstream_status=429", captured)
        self.assertIn("stage=groq.follow_up error_type=ReadTimeout upstream_status=-", captured)
        self.assertIn("stage=groq.follow_up error_type=InvalidResponse/IndexError upstream_status=200", captured)
        for private in (SECOND, "synthetic-account-b-token", "gsk_synthetic-test-key", "sensitive response text"):
            self.assertNotIn(private, captured)

    def test_planning_exception_is_distinct_from_upstream_errors(self):
        draft = self.start()
        with (
            patch("main.plan_day", side_effect=RuntimeError("private calendar detail")),
            self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs,
        ):
            self.assertEqual(self.send(SECOND, draft).status_code, 500)
        self.assertIn("stage=planning error_type=RuntimeError upstream_status=-", logs.output[0])
        self.assertNotIn("private calendar detail", str(logs.output))

    def test_groq_connection_failure_allows_resending_the_same_turn(self):
        draft = self.start()
        self.responses[SECOND] = "connect"
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            response = self.send(SECOND, draft)
        self.assertEqual(response.status_code, 503)
        self.assertIn("Koneksi ke asisten gagal", response.json()["detail"])
        self.assertIn("stage=groq.follow_up error_type=ConnectError", logs.output[0])
        self.assertEqual(self.link_calls, 0)
        result = self.send(SECOND, draft).json()
        self.assertEqual(result["draft"]["available_from"], "15:00:00")
        self.assertEqual(result["draft"]["available_until"], "21:00:00")

