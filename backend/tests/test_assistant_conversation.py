from datetime import date, datetime, time, timedelta
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo

import httpx
from anyio import run, to_thread
from fastapi.testclient import TestClient

from assistant import DayDraft, DurationAnswer, FollowUpIntent, ScheduleIntent, interpret_follow_up, read_duration_reply
from daily_plan import DailyPlan
from main import FixedAgenda, PersonalTask, app
from scheduling import WIB
from test_daily_plan import activity


def turn(action="revise", **values):
    fields = dict(
        action=action, available_from=None, available_until=None, activity_title=None,
        target_date_kind=None, target_date=None, new_activities=None, break_minutes=None,
    )
    return FollowUpIntent(**(fields | values))


class AssistantConversation(TestCase):
    def test_short_turns_preserve_required_activity_and_read_latest_calendar(self):
        day = datetime.now(WIB).date()

        def at(hour, minute=0):
            return datetime.combine(day, time(hour, minute), WIB)

        tasks = [
            PersonalTask(id="c1000000-0000-0000-0000-000000000001", title="Belajar ujian",
                         duration_minutes=120, due_at=at(21) + timedelta(days=1), priority="high"),
            PersonalTask(id="c1000000-0000-0000-0000-000000000002", title="Gym",
                         duration_minutes=75, priority="medium"),
            PersonalTask(id="c1000000-0000-0000-0000-000000000003", title="Belanja",
                         duration_minutes=45, priority="low"),
        ]
        calendar = [
            FixedAgenda(id="d1000000-0000-0000-0000-000000000001", title="Rapat",
                        starts_at=at(16), ends_at=at(17)),
        ]

        def read_rows(table, token, params, model):
            self.assertEqual(table, "calendar_slots")
            self.assertEqual(token, "account-a")
            return [] if "kind" in params else list(calendar)

        initial = ScheduleIntent(
            intent="daily_plan", ambiguity=None, task_title=None, date_kind="today",
            start_date=None, end_date=None, available_from=None, available_until=None,
            time_bounds=None, duration_minutes=None, session_count=None,
            daily_activities=None, wants_break=None, break_minutes=None,
        )
        scripted = {
            "Jam 3 sampai 9 malam": turn(available_from="15:00", available_until="21:00"),
            "Saya harus makan 30 menit antara 18.00 dan 20.00": turn(new_activities=[
                activity("Makan", "optional", 30, available_from="18:00", available_until="20:00"),
            ]),
            "Aku cuma sampai jam 8 malam": turn(available_until="20:00"),
            "Kenapa belanja dulu?": turn("explain", activity_title="Belanja"),
            "Belanjanya besok aja.": turn("postpone", activity_title="Belanja", target_date_kind="tomorrow"),
        }
        with (
            patch("main.list_personal_tasks", return_value=tasks),
            patch("main.list_supabase_rows", side_effect=read_rows) as reads,
            patch("main.interpret_request", return_value=initial),
            patch("main.interpret_follow_up", side_effect=lambda text, draft: scripted[text]),
            TestClient(app) as client,
        ):
            def send(message, draft=None):
                result = client.post("/api/personal-assistant", headers={"Authorization": "Bearer account-a"},
                                     json={"message": message, "draft": draft})
                self.assertEqual(result.status_code, 200, result.text)
                return result.json()

            reply = send("Hari ini enaknya ngapain dulu?")
            self.assertEqual(reply["message"], "Kamu senggang dari jam berapa sampai jam berapa?")
            self.assertIsNone(reply["daily_plan"])

            reply = send("Jam 3 sampai 9 malam", reply["draft"])
            scheduled = {row["title"]: row for row in reply["daily_plan"]["scheduled"]}
            self.assertEqual(datetime.fromisoformat(scheduled["Belajar ujian"]["deadline"]), at(21) + timedelta(days=1))
            self.assertEqual(reply["draft"]["available_from"], "15:00:00")
            self.assertEqual(reply["draft"]["available_until"], "21:00:00")

            reply = send("Saya harus makan 30 menit antara 18.00 dan 20.00", reply["draft"])
            self.assertIn("Gym", [row["title"] for row in reply["daily_plan"]["scheduled"]])
            calendar.append(FixedAgenda(id="d1000000-0000-0000-0000-000000000002", title="Agenda baru",
                                        starts_at=at(19, 30), ends_at=at(20)))

            reply = send("Aku cuma sampai jam 8 malam", reply["draft"])
            scheduled = {row["title"]: row for row in reply["daily_plan"]["scheduled"]}
            self.assertIn("Agenda baru", scheduled)
            self.assertEqual(scheduled["Makan"]["kind"], "required")
            self.assertEqual(reply["draft"]["available_from"], "15:00:00")
            self.assertEqual(reply["draft"]["available_until"], "20:00:00")
            self.assertIn("Gym", [row["title"] for row in reply["daily_plan"]["deferred"]])
            self.assertEqual(len([call for call in reads.call_args_list if "kind" not in call.args[2]]), 3)

            reply = send("Kenapa belanja dulu?", reply["draft"])
            self.assertIn("celah yang terlalu pendek", reply["message"])

            reply = send("Belanjanya besok aja.", reply["draft"])
            self.assertNotIn("Belanja", [row["title"] for row in reply["daily_plan"]["scheduled"]])
            self.assertIn("diusulkan pindah", next(
                item["reason"].casefold() for item in reply["daily_plan"]["deferred"] if item["title"] == "Belanja"
            ))
            self.assertIn("Makan", [row["title"] for row in reply["daily_plan"]["scheduled"]])

    def test_provider_receives_only_new_message_and_availability_flags(self):
        draft = DayDraft(
            date=datetime.now(WIB).date(), available_from=time(15),
            activities=[activity("Agenda pribadi rahasia", "required", 30)],
        )
        def provider(method, url, *, json, **kwargs):
            messages = json["messages"]
            self.assertEqual(len(messages), 2)
            self.assertNotIn("Agenda pribadi rahasia", str(messages))
            self.assertNotIn("15:00", messages[0]["content"].split("Availability fields already known:")[1])
            self.assertNotIn("example.test", messages[1]["content"])
            schema = json["response_format"]["json_schema"]["schema"]
            self.assertIn("duration_answers", schema["required"])
            self.assertIn("duration_reference", schema["required"])
            self.assertIn("preferred_from", schema["$defs"]["DailyActivityInput"]["required"])
            return httpx.Response(200, request=httpx.Request("POST", url), json={
                "choices": [{"message": {"content": turn(available_until="20:00").model_dump_json()}}],
            })
        with (
            patch.dict("os.environ", {"GROQ_API_KEY": "test-key"}),
            patch("assistant.send_upstream", side_effect=provider),
        ):
            result = run(to_thread.run_sync, interpret_follow_up, "Sampai jam 8 malam, a@example.test", draft)
        self.assertEqual(result.available_until, "20:00")
        self.assertIsNone(result.available_from)


class AssistantActivityClarification(TestCase):
    zone = ZoneInfo("Asia/Makassar")
    day = date(2026, 12, 12)

    def setUp(self):
        test = self

        class FrozenClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return test.at(10).astimezone(tz)

        self.calendar = []
        self.tasks = []
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch("main.datetime", FrozenClock))
        self.enterContext(patch("main.list_personal_tasks", side_effect=self.read_tasks))
        self.reads = self.enterContext(patch("main.list_supabase_rows", side_effect=self.read_calendar))

    def at(self, hour, minute=0):
        return datetime.combine(self.day, time(hour, minute), self.zone)

    def read_tasks(self, token):
        self.assertEqual(token, "account-a")
        return self.tasks

    def read_calendar(self, table, token, params, model):
        self.assertEqual((table, token), ("calendar_slots", "account-a"))
        return [] if "kind" in params else list(self.calendar)

    def send(self, message, draft=None):
        result = self.client.post("/api/personal-assistant", headers={"Authorization": "Bearer account-a"},
                                  json={"message": message, "draft": draft, "time_zone": self.zone.key})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def intent(self, activities, start=None, end=None):
        return ScheduleIntent(
            intent="daily_plan", ambiguity="duration", task_title=None, date_kind="today",
            start_date=None, end_date=None, available_from=start, available_until=end,
            time_bounds=None, duration_minutes=None, session_count=None,
            daily_activities=activities, wants_break=False, break_minutes=None,
        )

    def task(self, i, title, duration, due):
        return PersonalTask(id=f"e1000000-0000-0000-0000-{i:012d}", title=title,
                            duration_minutes=duration, due_at=due, priority="high")

    def agenda(self, i, title, start, end):
        return FixedAgenda(id=f"f1000000-0000-0000-0000-{i:012d}", title=title,
                           starts_at=self.at(start), ends_at=self.at(end))

    def test_original_estimate_finishes_plan_and_postponing_one_activity_keeps_the_rest(self):
        due = self.at(21)
        self.tasks = [self.task(1, "Belajar ujian Kimia", 120, due)]
        original = self.intent([activity("PR", "task", None), activity("Belanja", "optional", 45),
                                activity("Belajar ujian", "task", None)])
        patches = {
            "Hari ini dari jam 12 siang sampai 9 malam, paling belajar ujian di malam aja.": turn(
                available_from="12:00", available_until="21:00", new_activities=[
                    activity("Belajar ujian", "task", None, preferred_from="18:00"),
                ],
            ),
            "Belanja besok aja": turn("postpone", activity_title="Belanja", target_date_kind="tomorrow"),
        }
        with (patch("main.interpret_request", return_value=original),
              patch("main.interpret_follow_up", side_effect=lambda text, draft: patches[text]) as provider):
            reply = self.send("Tolong susun PR, belanja, dan belajar ujian.")
            self.assertIn("senggang", reply["message"])
            reply = self.send(next(iter(patches)), reply["draft"])
            self.assertIn("perkiraan durasi PR", reply["message"])
            self.assertEqual(reply["draft"]["duration_questions"], ["PR"])
            self.assertTrue(next(row for row in reply["daily_plan"]["deferred"] if row["title"] == "PR")["duration_unknown"])
            reply = self.send("Kurang tau sih, mungkin 1 jam bisa selesai.", reply["draft"])
            self.assertEqual(provider.call_count, 1)
            self.assertEqual(reply["draft"]["activities"][0]["duration_minutes"], 60)
            self.assertEqual(reply["draft"]["date"], self.day.isoformat())
            self.assertEqual(reply["draft"]["time_zone"], self.zone.key)
            self.assertEqual((reply["draft"]["available_from"], reply["draft"]["available_until"]), ("12:00:00", "21:00:00"))
            scheduled = {row["title"]: row for row in reply["daily_plan"]["scheduled"]}
            self.assertEqual(set(scheduled), {"PR", "Belanja", "Belajar ujian"})
            self.assertEqual(scheduled["PR"]["duration_source"], "chat_estimate")
            self.assertEqual(scheduled["Belajar ujian"]["duration_source"], "stored_task")
            self.assertEqual(datetime.fromisoformat(scheduled["Belajar ujian"]["starts_at"]), self.at(18))
            self.assertEqual(datetime.fromisoformat(scheduled["Belajar ujian"]["deadline"]), due)
            self.calendar.append(self.agenda(1, "Agenda terbaru", 18, 19))
            revised = self.send("Belanja besok aja", reply["draft"])
            self.assertEqual(revised["draft"]["activities"], reply["draft"]["activities"])
            self.assertEqual(revised["draft"]["available_until"], "21:00:00")
            updated = {row["title"]: row for row in revised["daily_plan"]["scheduled"]}
            self.assertNotIn("Belanja", updated)
            self.assertTrue(updated["Agenda terbaru"]["is_saved"])
            self.assertEqual(datetime.fromisoformat(updated["Belajar ujian"]["starts_at"]), self.at(19))
            self.assertIn("13/12/2026", next(row["reason"] for row in revised["daily_plan"]["deferred"] if row["title"] == "Belanja"))

    def test_groups_unknown_durations_and_distinguishes_them_from_capacity(self):
        initial = self.intent([activity("PR", "task", None), activity("Belanja", "optional", None),
                               activity("Baca", "required", 60), activity("Olahraga", "optional", 90)], "12:00", "13:30")
        with patch("main.interpret_request", return_value=initial):
            reply = self.send("Susun empat kegiatan hari ini.")
        self.assertEqual(reply["draft"]["duration_questions"], ["PR", "Belanja"])
        self.assertIn("PR, Belanja", reply["message"])
        rows = {row["title"]: row for row in reply["daily_plan"]["deferred"]}
        self.assertTrue(rows["PR"]["duration_unknown"] and rows["Belanja"]["duration_unknown"])
        self.assertFalse(rows["Olahraga"]["duration_unknown"])
        self.assertIn("Tidak ada slot utuh 90 menit", rows["Olahraga"]["reason"])
        self.assertIn("Olahraga", reply["daily_plan"]["next_step"])
        self.assertEqual([row["title"] for row in reply["daily_plan"]["scheduled"]], ["Baca"])
        unnamed = self.send("Mungkin 1 jam", reply["draft"])
        self.assertIn("untuk kegiatan yang mana", unnamed["message"])
        named = self.send("PR", unnamed["draft"])
        self.assertEqual(named["draft"]["activities"][0]["duration_minutes"], 60)
        self.assertEqual(named["draft"]["duration_questions"], ["Belanja"])
        with patch("main.interpret_follow_up", return_value=turn(duration_answers=[
            DurationAnswer(activity_title="PR", minutes=60), DurationAnswer(activity_title="Belanja", minutes=20),
        ])):
            grouped = self.send("PR 1 jam dan belanja 20 menit", reply["draft"])
        self.assertEqual(grouped["draft"]["duration_questions"], [])
        self.assertEqual([row["title"] for row in grouped["daily_plan"]["scheduled"]], ["Baca", "Belanja"])

    def test_combined_reply_links_the_previous_estimate_and_updates_all_new_durations(self):
        initial = self.intent([activity("PR", "task"), activity("belanja", "optional"),
                               activity("belajar ujian", "task", preferred_from="18:00")], "12:00", "21:00")
        initial.intent = "clarify"  # A provider may still mark missing durations as a clarification.
        self.calendar = [self.agenda(1, "Agenda tetap", 15, 16)]
        with (patch("main.interpret_request", return_value=initial),
              patch("main.interpret_follow_up", side_effect=AssertionError("Local duration flow should not need Groq"))):
            started = self.send("Susun PR, belanja, dan belajar hari ini, belajar malam saja.")
            unnamed = self.send("mungkin 1 jam bisa selesai", started["draft"])
            self.assertIn("Perkiraan 60 menit itu untuk kegiatan yang mana?", unnamed["message"])
            self.assertEqual(unnamed["draft"]["pending_estimates"], [
                {"minutes": 60, "options": ["PR", "belanja", "belajar ujian"]},
            ])
            combined = self.send("itu untuk PR, kalau belajar mungkin 1,5 jam dan belanja 1 jam", unnamed["draft"])
            corrected = self.send("ubah durasi belanja jadi 90 menit", combined["draft"])
        draft = combined["draft"]
        self.assertEqual([item["duration_minutes"] for item in draft["activities"]], [60, 60, 90])
        self.assertEqual([item["duration_minutes"] for item in corrected["draft"]["activities"]], [60, 90, 90])
        self.assertEqual(draft["duration_questions"], [])
        self.assertEqual(draft["pending_estimates"], [])
        self.assertIsNone(combined["message"])
        self.assertEqual((draft["date"], draft["time_zone"], draft["available_from"], draft["available_until"]),
                         (self.day.isoformat(), self.zone.key, "12:00:00", "21:00:00"))
        self.assertEqual(corrected["draft"]["activities"][2]["preferred_from"], "18:00")
        for response in (combined, corrected):
            placed = {item["title"]: item for item in response["daily_plan"]["scheduled"]}
            self.assertEqual(datetime.fromisoformat(placed["belajar ujian"]["starts_at"]), self.at(18))
            self.assertTrue(placed["Agenda tetap"]["is_saved"])
            self.assertEqual(datetime.fromisoformat(placed["Agenda tetap"]["starts_at"]), self.at(15))

    def test_duration_formats_ordinals_and_compound_activity_names(self):
        for text, minutes in (("1,5 jam", 90), ("setengah jam", 30), ("90 menit", 90)):
            with self.subTest(text=text):
                self.assertEqual(read_duration_reply(text), minutes)
        initial = self.intent([activity("Mentoring", "task"), activity("Tinjau dan catat", "task"),
                               activity("Rakit mockup", "task")], "12:00", "21:00")
        with (patch("main.interpret_request", return_value=initial),
              patch("main.interpret_follow_up", side_effect=AssertionError("Local duration flow should not need Groq"))):
            started = self.send("Susun Mentoring, Tinjau dan catat, serta Rakit mockup.")
            unnamed = self.send("setengah jam", started["draft"])
            named = self.send("yang pertama, Tinjau dan catat 90 menit dan Rakit mockup 1,5 jam", unnamed["draft"])
        self.assertEqual([item["duration_minutes"] for item in named["draft"]["activities"]], [30, 90, 90])
        self.assertEqual(named["draft"]["pending_estimates"], [])
        self.assertIsNotNone(named["daily_plan"])

    def test_provider_patch_applies_reference_estimates_and_other_changes_together(self):
        initial = self.intent([activity("PR", "task"), activity("belajar", "task")], "12:00", "21:00")
        with patch("main.interpret_request", return_value=initial):
            started = self.send("Susun PR dan belajar.")
        unnamed = self.send("1 jam", started["draft"])
        # A draft already open before the new release still carries its estimate.
        legacy = unnamed["draft"] | {"pending_estimates": [], "unassigned_duration": 60}
        patch_value = turn(action="clarify", available_until="20:00", duration_reference="PR",
                           duration_answers=[DurationAnswer(activity_title="belajar", minutes=90)])
        with patch("main.interpret_follow_up", return_value=patch_value) as provider:
            reply = self.send("Itu untuk PR, belajar 90 menit, aku cuma punya waktu sampai 8 malam.", legacy)
        provider.assert_called_once()
        self.assertEqual([item["duration_minutes"] for item in reply["draft"]["activities"]], [60, 90])
        self.assertEqual(reply["draft"]["available_until"], "20:00:00")
        self.assertEqual(reply["draft"]["duration_questions"], [])
        self.assertEqual(reply["draft"]["pending_estimates"], [])

    def test_named_estimate_remains_applied_while_the_previous_target_is_ambiguous(self):
        initial = self.intent([activity("Mentoring", "task"), activity("Rakit mockup", "task"),
                               activity("Latihan", "task")], "12:00", "21:00")
        with patch("main.interpret_request", return_value=initial):
            started = self.send("Susun tiga kegiatan.")
        unnamed = self.send("60 menit", started["draft"])
        one_known = self.send("Mentoring 30 menit", unnamed["draft"])
        self.assertIn("Perkiraan 60 menit", one_known["message"])
        self.assertEqual(one_known["draft"]["duration_questions"], ["Rakit mockup", "Latihan"])
        original_order = self.send("yang kedua", one_known["draft"])
        self.assertEqual([item["duration_minutes"] for item in original_order["draft"]["activities"]], [30, 60, None])
        self.assertIn("durasi Latihan", original_order["message"])

    def test_estimate_can_resume_a_draft_from_before_duration_questions_were_tracked(self):
        legacy = DayDraft(date=self.day, time_zone=self.zone.key, available_from=time(12), available_until=time(21),
                          activities=[activity("PR", "task", None)]).model_dump(mode="json", exclude_unset=True)
        with patch("main.interpret_follow_up", return_value=turn("clarify")) as provider:
            reply = self.send("Kurang tau sih, mungkin 1 jam bisa selesai.", legacy)
        provider.assert_not_called()
        self.assertEqual(reply["draft"]["activities"][0]["duration_minutes"], 60)
        self.assertEqual(reply["daily_plan"]["scheduled"][0]["title"], "PR")

    def test_ambiguous_stored_task_needs_choice_and_does_not_overwrite_the_chat_estimate(self):
        self.tasks = [self.task(1, "PR Matematika", 120, self.at(18)),
                      self.task(2, "PR Fisika", 90, self.at(17))]
        with patch("main.interpret_request", return_value=self.intent([activity("PR", "task", 60)], "12:00", "21:00")):
            reply = self.send("Susun rencana untuk PR, mungkin 1 jam.")
        self.assertIsNone(reply["daily_plan"])
        self.assertIn("PR Matematika", reply["message"])
        self.assertIn("PR Fisika", reply["message"])
        chosen = self.send("2", reply["draft"])
        planned, = chosen["daily_plan"]["scheduled"]
        self.assertEqual(planned["duration_source"], "stored_task")
        self.assertEqual(datetime.fromisoformat(planned["deadline"]), self.at(17))
        self.assertEqual(datetime.fromisoformat(planned["ends_at"]) - datetime.fromisoformat(planned["starts_at"]), timedelta(minutes=90))
        self.assertEqual(chosen["draft"]["activities"][0]["duration_minutes"], 60)
        self.assertIn("Estimasi di chat adalah 60 menit", " ".join(chosen["daily_plan"]["assumptions"]))
        self.assertEqual(self.tasks[1].duration_minutes, 90)

    def test_evening_preference_falls_back_but_hard_start_never_does(self):
        self.calendar.append(self.agenda(1, "Agenda malam", 18, 21))
        initial = self.intent([activity("Belajar ujian", "task", 60, preferred_from="18:00"),
                               activity("PR", "task", 60)], "12:00", "21:00")
        with patch("main.interpret_request", return_value=initial):
            soft = self.send("PR dan belajar ujian, paling belajar malam aja.")
        self.assertEqual(len(soft["daily_plan"]["scheduled"]), 3)
        self.assertIn("di luar jam yang disukai", " ".join(soft["daily_plan"]["assumptions"]))
        with patch("main.interpret_follow_up", return_value=turn(new_activities=[
            activity("Belajar ujian", "task", None, available_from="19:00"),
        ])):
            hard = self.send("Belajar ujian cuma bisa setelah jam 7 malam.", soft["draft"])
        scheduled = [row["title"] for row in hard["daily_plan"]["scheduled"]]
        self.assertEqual(scheduled, ["PR", "Agenda malam"])
        deferred, = hard["daily_plan"]["deferred"]
        self.assertIn("paling cepat 19:00", deferred["reason"])
        self.assertFalse(deferred["duration_unknown"])
        self.assertEqual(hard["draft"]["available_from"], "12:00:00")
        self.assertEqual(hard["draft"]["available_until"], "21:00:00")


class AssistantAvailabilityRegression(TestCase):
    def test_revisions_keep_saved_calendar_and_report_overdue_tasks(self):
        today = datetime.now(WIB).date()
        day = today + timedelta(days=1)

        def at(hour, minute=0):
            return datetime.combine(day, time(hour, minute), WIB)

        calendar = [
            FixedAgenda(id="d2000000-0000-0000-0000-000000000001", title="Agenda tersimpan sore",
                        starts_at=at(19), ends_at=at(21)),
        ]
        tasks = [
            PersonalTask(id="c2000000-0000-0000-0000-000000000001", title="Latihan kuis",
                         duration_minutes=60, due_at=at(18, 45), priority="high"),
            PersonalTask(id="c2000000-0000-0000-0000-000000000002", title="Kuis lama",
                         duration_minutes=30, due_at=datetime.combine(today - timedelta(days=1), time(17), WIB),
                         priority="high"),
        ]
        original_calendar = [entry.model_dump() for entry in calendar]
        initial = ScheduleIntent(
            intent="daily_plan", ambiguity=None, task_title=None, date_kind="explicit",
            start_date=day.isoformat(), end_date=None, available_from=None, available_until=None,
            time_bounds=None, duration_minutes=None, session_count=None, wants_break=None, break_minutes=None,
            daily_activities=[activity("Makan", "required", 30, available_from="18:00", available_until="20:00")],
        )

        def read_rows(table, token, params, model):
            self.assertEqual(table, "calendar_slots")
            self.assertEqual(token, "account-a")
            if "kind" in params:
                return []
                self.assertEqual(datetime.fromisoformat(params["ends_at"][3:]), at(0))
                self.assertEqual(datetime.fromisoformat(params["starts_at"][3:]), at(0) + timedelta(days=1))
            return list(calendar)

        with (
            patch("main.interpret_request", return_value=initial),
            patch("main.interpret_follow_up", return_value=turn(available_from="15:00", available_until="21:00")) as provider,
            patch("main.list_personal_tasks", return_value=tasks),
            patch("main.list_supabase_rows", side_effect=read_rows),
            TestClient(app) as client,
        ):
            def send(text, draft=None):
                response = client.post("/api/personal-assistant", headers={"Authorization": "Bearer account-a"},
                                       json={"message": text, "draft": draft})
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()

            first = send("Hari ini enaknya ngapain dulu?")
            self.assertEqual(first["message"], "Kamu senggang dari jam berapa sampai jam berapa?")
            partial = send("Mulai jam 3 sore", first["draft"])
            self.assertEqual(partial["message"], "Kamu senggang sampai jam berapa?")
            initial_plan = send("Jam 3 sampai 9 malam", first["draft"])
            self.assertEqual(initial_plan["draft"]["available_until"], "21:00:00")
            draft = initial_plan["draft"]

            for text, limit in (
                ("Aku cuma sampai jam 8 malam", 20),
                ("Aku cuma sampai jam 8 malma", 20),
                ("Aku cuma sampai jam 7 malam", 19),
                ("Aku cuma sampai jam 9 malam", 21),
            ):
                with self.subTest(text=text):
                    previous = draft if limit < 21 else send("Aku cuma sampai jam 8 malam", draft)["draft"]
                    reply = send(text, previous)
                    self.assertEqual(reply["draft"]["date"], day.isoformat())
                    self.assertEqual(reply["draft"]["available_from"], "15:00:00")
                    self.assertEqual(reply["draft"]["available_until"], f"{limit}:00:00")
                    self.assertEqual(reply["draft"]["activities"], draft["activities"])
                    self.assertIn(f"Waktu untuk aktivitas baru 15:00–{limit}:00 WIB", reply["message"])
                    if limit < 21:
                        self.assertIn("Agenda tersimpan tetap", reply["message"])
                    plan = DailyPlan.model_validate(reply["daily_plan"])
                    saved = next(row for row in plan.scheduled if row.is_saved)
                    self.assertEqual((saved.starts_at, saved.ends_at), (at(19), at(21)))
                    self.assertTrue(all(row.ends_at <= at(limit) for row in plan.scheduled if not row.is_saved))
                    self.assertTrue(all(a.ends_at <= b.starts_at for a, b in zip(plan.scheduled, plan.scheduled[1:])))
                    self.assertIn("Makan", [row.title for row in plan.scheduled if row.kind == "required"])
                    self.assertEqual(next(row.deadline for row in plan.scheduled if row.title == "Latihan kuis"), at(18, 45))
                    late = next(row for row in plan.deferred if row.title == "Kuis lama")
                    self.assertTrue(late.overdue)
                    self.assertEqual(late.deadline, tasks[1].due_at)

            unclear = send("jam 8 malma", draft)
            self.assertEqual(unclear["message"], "Pukul 20:00 WIB itu untuk jam mulai atau jam selesai?")
            self.assertEqual(send("selesai", unclear["draft"])["draft"]["available_until"], "20:00:00")
            unclear = send("Aku cuma sampai jam 8", draft)
            self.assertEqual(unclear["message"], "Maksudmu jam selesai pukul 08:00 atau 20:00 WIB?")
            self.assertEqual(send("malam", unclear["draft"])["draft"]["available_until"], "20:00:00")
            self.assertEqual(provider.call_count, 1)
            self.assertEqual([entry.model_dump() for entry in calendar], original_calendar)

