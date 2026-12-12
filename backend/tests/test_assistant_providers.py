from datetime import datetime
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo

import httpx
from anyio import run, to_thread
from fastapi.testclient import TestClient

from assistant import FollowUpIntent, ScheduleIntent, request_intent
from main import app
from test_assistant_conversation import turn
from test_daily_plan import activity


CASES = (
    ("Besok aku kosong jam 2 siang sampai 9 malam. Bantu susun waktu buat revisi slide, beli alat tulis, dan latihan presentasi. Latihannya aku prefer malam.",
     ("revisi slide", "beli alat tulis", "latihan presentasi")),
    ("Susun waktu buat revisi slide, beli alat tulis, dan latihan presentasi. Latihan prefer malam. Besok senggang 14:00 sampai 21:00.",
     ("revisi slide", "beli alat tulis", "latihan presentasi")),
    ("Luang besok jam 2 siang sampai 9 malam. Atur waktu untuk baca jurnal, fotokopi modul, serta latihan debat. Latihan debat lebih suka malam.",
     ("baca jurnal", "fotokopi modul", "latihan debat")),
)
ACCOUNT = {"Authorization": "Bearer fixture-session"}


class FixtureDate(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 12, 12, 9, tzinfo=ZoneInfo("Asia/Jakarta")).astimezone(tz)


def extraction(titles):
    return ScheduleIntent(
        intent="daily_plan", ambiguity=None, task_title=None, date_kind="tomorrow",
        start_date=None, end_date=None, available_from="14:00", available_until="21:00",
        time_bounds="availability", duration_minutes=None, session_count=None,
        daily_activities=[activity(title, "optional", preferred_from="18:00" if index == 2 else None)
                          for index, title in enumerate(titles)],
        wants_break=None, break_minutes=None,
    )


class AssistantProviders(TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch("main.datetime", FixtureDate))
        self.enterContext(patch("main.list_personal_tasks", return_value=[]))
        self.enterContext(patch("main.list_supabase_rows", return_value=[]))
        self.enterContext(patch.dict("os.environ", {
            "ASSISTANT_PROVIDER": "groq", "ASSISTANT_MODEL": "",
            "GROQ_API_KEY": "gsk_fixture-key", "GROQ_MODEL": "fixture-groq",
            "GEMINI_API_KEY": "fixture-gemini-key", "GEMINI_MODEL": "fixture-gemini",
        }))

    def ask(self, message, draft=None):
        result = self.client.post("/api/personal-assistant", headers=ACCOUNT, json={"message": message, "draft": draft})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_both_envelopes_use_same_validation_routing_and_duration_draft(self):
        for provider in ("groq", "gemini"):
            for index, (message, titles) in enumerate(CASES):
                with self.subTest(provider=provider, case=index), patch.dict("os.environ", {
                    "ASSISTANT_PROVIDER": provider, "ASSISTANT_MODEL": f"override-{provider}",
                }):
                    raw = extraction(titles)
                    requests = []

                    def upstream(method, url, *, headers, json, **options):
                        self.assertEqual(method, "POST")
                        if provider == "gemini":
                            self.assertTrue(url.endswith("/override-gemini:generateContent"))
                            self.assertEqual(headers, {"x-goog-api-key": "fixture-gemini-key"})
                            schema = json["generationConfig"]["responseJsonSchema"]
                            self.assertEqual(json["generationConfig"]["responseMimeType"], "application/json")
                            system, user = json["systemInstruction"]["parts"][0]["text"], json["contents"][0]["parts"][0]["text"]
                        else:
                            self.assertIn("api.groq.com", url)
                            self.assertEqual(headers, {"Authorization": "Bearer gsk_fixture-key"})
                            self.assertEqual(json["model"], "override-groq")
                            schema = json["response_format"]["json_schema"]["schema"]
                            system, user = (m["content"] for m in json["messages"])
                        self.assertNotIn("fixture-session", user + system)
                        self.assertNotIn("a@example.test", user)
                        self.assertNotIn("AIza_fixture-secret", user)
                        first = "intent" in schema["properties"]
                        self.assertEqual(schema, (ScheduleIntent if first else FollowUpIntent).model_json_schema())
                        requests.append(first)
                        if not first:
                            result = turn(new_activities=[activity(titles[0], "optional", 45),
                                                          activity(titles[1], "optional", 30)])
                        elif index == 0 and provider == "groq":
                            # A valid schema used to fall through to the generic task question.
                            result = raw.model_copy(update={"intent": "schedule"})
                        elif index == 0 and provider == "gemini":
                            if "explicitly requests a plan for a list" in system:
                                result = raw.model_copy(update={"date_kind": None, "available_until": None})
                            else:
                                result = raw.model_copy(update={"intent": "clarify", "ambiguity": "task", "daily_activities": None})
                        else:
                            result = raw
                        content = result.model_dump_json()
                        envelope = {"candidates": [{"finishReason": "STOP", "content": {
                            "parts": [{"thought": True, "text": "irrelevant"}, {"text": content}],
                        }}]} if provider == "gemini" else {"choices": [{"message": {"content": content}}]}
                        return httpx.Response(200, request=httpx.Request(method, url), json=envelope)

                    with patch("assistant.send_upstream", side_effect=upstream):
                        first = self.ask(message)
                        self.assertIn("perkiraan durasi", first["message"])
                        self.assertEqual(first["draft"]["duration_questions"], list(titles))
                        self.assertEqual(first["draft"]["date"], "2026-12-13")
                        self.assertEqual(first["draft"]["available_from"], "14:00:00")
                        self.assertEqual(first["draft"]["available_until"], "21:00:00")
                        second = self.ask("Estimasi untuk dua saja dulu. a@example.test AIza_fixture-secret", first["draft"])
                        self.assertEqual(second["draft"]["duration_questions"], [titles[2]])
                        self.assertIn(titles[2], second["message"])
                        self.assertNotIn(titles[0], second["message"])
                        final = self.ask(f"{titles[2]} 90 menit", second["draft"])
                    self.assertEqual(requests, [True, True, False] if index == 0 and provider == "gemini" else [True, False])
                    draft = final["draft"]
                    self.assertEqual(draft["date"], "2026-12-13")
                    self.assertEqual((draft["available_from"], draft["available_until"]), ("14:00:00", "21:00:00"))
                    self.assertEqual(draft["activities"][2]["preferred_from"], "18:00")
                    self.assertEqual([a["duration_minutes"] for a in draft["activities"]], [45, 30, 90])
                    self.assertEqual(draft["duration_questions"], [])
                    self.assertEqual(len(final["daily_plan"]["scheduled"]), 3)

    def test_gemini_invalid_json_shape_never_creates_a_plan_or_falls_back(self):
        bad = httpx.Response(200, request=httpx.Request("POST", "https://example.test"), json={
            "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": '{"intent":"unknown"}'}]}}],
        })
        with (patch.dict("os.environ", {"ASSISTANT_PROVIDER": "gemini"}),
              patch("assistant.send_upstream", return_value=bad) as call,
              self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs):
            result = self.client.post("/api/personal-assistant", headers=ACCOUNT, json={"message": "Susun rencana"})
        self.assertEqual(result.status_code, 503)
        call.assert_called_once()
        self.assertIn("stage=gemini.intent error_type=InvalidResponse/ValidationError", " ".join(logs.output))
        self.assertNotIn("fixture-session", " ".join(logs.output))

    def test_team_model_request_still_uses_groq_settings(self):
        answer = extraction(CASES[0][1])

        async def upstream(method, url, *, headers, json, **options):
            self.assertIn("api.groq.com", url)
            self.assertEqual(json["model"], "fixture-groq")
            return httpx.Response(200, request=httpx.Request(method, url), json={
                "choices": [{"message": {"content": answer.model_dump_json()}}],
            })

        with (patch.dict("os.environ", {"ASSISTANT_PROVIDER": "gemini", "ASSISTANT_MODEL": "override-personal"}),
              patch("assistant.send_upstream", side_effect=upstream)):
            result = run(to_thread.run_sync, request_intent, "Fixture Tim", "Parse saja", ScheduleIntent)
        self.assertEqual(result, answer)
