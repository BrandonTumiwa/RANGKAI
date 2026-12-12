from datetime import date, timedelta
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from assistant import ScheduleIntent, explicitly_required
from daily_plan import DailyActivityInput, DailyPlan, PlanNeedsInput, plan_day
from main import FixedAgenda, app


def activity(title, kind, minutes=None, **constraints):
    fields = dict(
        title=title, kind=kind, duration_minutes=minutes, priority=None,
        starts_at=None, ends_at=None, available_from=None, available_until=None,
        deadline=None, after=None, before=None,
    )
    return DailyActivityInput(**(fields | constraints))


class DailyPlanDemo(TestCase):
    def test_day_with_full_and_short_availability(self):
        activities = [
            activity("Rapat", "fixed", starts_at="16:00", ends_at="17:00"),
            activity("Belajar ujian", "task", 120, priority="high"),
            activity("Makan", "required", 30, available_from="18:00", available_until="20:00"),
            activity("Gym", "optional", 75),
            activity("Mandi", "optional", 20, after="Gym"),
            activity("Belanja", "optional", 45),
        ]

        for end in ("22:00", "20:00"):
            with self.subTest(end=end):
                plan = plan_day(date(2026, 12, 9), "15:00", end, activities, [])
                blocks = {block.title: block for block in plan.scheduled}
                times = lambda title: (
                    blocks[title].starts_at.strftime("%H:%M"),
                    blocks[title].ends_at.strftime("%H:%M"),
                )
                self.assertEqual(times("Rapat"), ("16:00", "17:00"))
                study = blocks["Belajar ujian"]
                self.assertEqual(study.ends_at - study.starts_at, timedelta(hours=2))
                self.assertEqual(times("Belanja"), ("15:00", "15:45"))
                self.assertIsNone(blocks["Belanja"].deadline)
                self.assertIsNone(study.deadline)
                self.assertGreaterEqual(times("Makan")[0], "18:00")
                self.assertLessEqual(times("Makan")[1], "20:00")
                self.assertEqual(blocks["Makan"].ends_at - blocks["Makan"].starts_at, timedelta(minutes=30))
                self.assertTrue(all(
                    first.ends_at <= second.starts_at for first, second in zip(plan.scheduled, plan.scheduled[1:])
                ))
                self.assertIn("sesi berprioritas tinggi tetap mendapat waktu utuh", plan.decision or "")

                if end == "22:00":
                    self.assertEqual(len(blocks), 6)
                    self.assertGreaterEqual(blocks["Mandi"].starts_at, blocks["Gym"].ends_at)
                    self.assertEqual(blocks["Gym"].ends_at - blocks["Gym"].starts_at, timedelta(minutes=75))
                    self.assertEqual(blocks["Mandi"].ends_at - blocks["Mandi"].starts_at, timedelta(minutes=20))
                    self.assertEqual(plan.deferred, [])
                else:
                    deferred = {item.title: item.reason for item in plan.deferred}
                    self.assertEqual(set(deferred), {"Gym", "Mandi"})
                    self.assertIn("Tidak ada slot utuh 75 menit", deferred["Gym"])
                    self.assertEqual(deferred["Mandi"], "Menunggu Gym.")


class DailyPlanRequirements(TestCase):
    def test_priority_selects_high_when_only_one_task_fits(self):
        high = activity("Presentasi", "task", 60, priority="high", deadline="18:00")
        medium = activity("Baca materi", "task", 60, priority="medium", deadline="18:00")
        fixed = activity("Kelas", "fixed", starts_at="16:00", ends_at="16:30")
        required = activity("Istirahat", "required", 30, available_from="16:30", available_until="17:00")
        for task in (medium, high):
            self.assertEqual(plan_day(date(2026, 12, 12), "16:00", "18:00", [fixed, required, task], []).deferred, [])
        plan = plan_day(date(2026, 12, 12), "16:00", "18:00", [medium, fixed, required, high], [])
        self.assertEqual([item.title for item in plan.scheduled], ["Kelas", "Istirahat", "Presentasi"])
        self.assertEqual(plan.recommendation.title, "Istirahat")
        self.assertEqual([(item.title, item.priority) for item in plan.scheduled if item.priority], [("Presentasi", "high")])
        self.assertIn("60 menit", plan.deferred[0].reason)
        self.assertEqual(plan.deferred[0].title, "Baca materi")

    def test_medium_starts_first_to_preserve_its_deadline_and_high_stays_scheduled(self):
        high = activity("Latihan", "task", 60, priority="high", deadline="18:00")
        medium = activity("Kirim formulir", "task", 60, priority="medium", deadline="17:00")
        plan = plan_day(date(2026, 12, 12), "16:00", "18:00", [high, medium], [])
        self.assertEqual([item.title for item in plan.scheduled], ["Kirim formulir", "Latihan"])
        self.assertEqual(plan.recommendation.title, "Kirim formulir")
        self.assertIn("deadline", plan.recommendation.reason)
        self.assertTrue(all(item.ends_at == item.deadline for item in plan.scheduled))
        self.assertEqual(plan.deferred, [])

    def test_original_request_recovers_required_activity_and_defers_high_task(self):
        tasks = [
            activity("Rapat", "fixed", starts_at="16:00", ends_at="17:00"),
            activity("Belajar ujian", "task", 120, priority="high"),
            # Simulate the provider mislabeling "harus makan" as optional.
            activity("Makan", "optional", 30, available_from="18:00", available_until="20:00"),
            activity("Gym", "optional", 75),
            activity("Mandi", "optional", 20, after="Gym"),
            activity("Belanja", "optional", 45),
        ]
        intent = ScheduleIntent(
            intent="daily_plan", ambiguity=None, task_title=None, date_kind="explicit",
            start_date="2026-12-11", end_date=None, available_from="15:00", available_until="22:00",
            time_bounds=None, duration_minutes=None, session_count=None,
            daily_activities=tasks, wants_break=None, break_minutes=None,
        )
        project = FixedAgenda(
            id="3dd566ca-1949-45fb-8220-49faaaf76207", title="projek aol",
            starts_at="2026-12-11T19:00:00+07:00", ends_at="2026-12-11T21:00:00+07:00",
        )
        with (
            patch("main.interpret_request", return_value=intent),
            patch("main.list_personal_tasks", return_value=[]),
            patch("main.list_supabase_rows", return_value=[project]),
            TestClient(app) as client,
        ):
            response = client.post("/api/personal-assistant", headers={"Authorization": "Bearer test-token"}, json={
                "message": "Ada rapat tetap 16.00–17.00. Saya perlu belajar ujian dua jam utuh, prioritas High. "
                           "Saya juga harus makan 30 menit antara 18.00 dan 20.00, "
                           "mau gym 75 menit dan mandi 20 menit setelah gym, serta belanja 45 menit kalau masih muat.",
            })
        self.assertEqual(response.status_code, 200, response.text)
        plan = DailyPlan.model_validate(response.json()["daily_plan"])
        blocks = {item.title: item for item in plan.scheduled}

        self.assertEqual(blocks["Makan"].kind, "required")
        self.assertGreaterEqual(blocks["Makan"].starts_at.strftime("%H:%M"), "18:00")
        self.assertLessEqual(blocks["Makan"].ends_at.strftime("%H:%M"), "20:00")
        self.assertEqual(blocks["Makan"].ends_at - blocks["Makan"].starts_at, timedelta(minutes=30))
        self.assertEqual(blocks["Rapat"].starts_at.strftime("%H:%M"), "16:00")
        self.assertEqual(blocks["projek aol"].ends_at.strftime("%H:%M"), "21:00")
        self.assertNotIn("Belajar ujian", blocks)
        self.assertTrue(all(a.ends_at <= b.starts_at for a, b in zip(plan.scheduled, plan.scheduled[1:])))
        study = next(item for item in plan.deferred if item.title == "Belajar ujian")
        self.assertIn("120 menit", study.reason)
        self.assertIn("kebutuhan wajib", study.reason)
        self.assertIn("Perluas jam tersedia", plan.next_step or "")

    def test_another_required_activity_can_displace_high_work_or_prompt_for_change(self):
        day = date(2027, 1, 18)
        self.assertTrue(explicitly_required("Jemput adik", "Saya mesti jemput adik sebelum jam 8."))
        self.assertFalse(explicitly_required("Jemput adik", "Saya tidak harus jemput adik hari ini."))
        self.assertFalse(explicitly_required("Jemput adik", "Jemput adik tidak wajib hari ini."))
        fixed = activity("Rapat sekolah", "fixed", starts_at="08:00", ends_at="09:00")
        high = activity("Latihan presentasi", "task", 90, priority="high")
        pickup = activity("Jemput adik", "required", 30, available_from="07:00", available_until="07:40")

        plan = plan_day(day, "06:00", "09:00", [fixed, pickup, high], [])
        self.assertEqual([block.title for block in plan.scheduled], ["Jemput adik", "Rapat sekolah"])
        self.assertEqual([item.title for item in plan.deferred], ["Latihan presentasi"])

        other_need = activity("Ambil obat", "required", 30, available_from="07:00", available_until="07:40")
        with self.assertRaisesRegex(PlanNeedsInput, r"Ada konflik jadwal.*Jemput adik.*Ambil obat.*Batas mana yang boleh diubah"):
            plan_day(day, "06:00", "09:00", [fixed, pickup, other_need, high], [])

        overlapping_fixed = activity("Pertemuan", "fixed", starts_at="06:45", ends_at="07:45")
        with self.assertRaisesRegex(PlanNeedsInput, r"Ada konflik jadwal.*Jemput adik.*Batas mana yang boleh diubah"):
            plan_day(day, "06:00", "09:00", [overlapping_fixed, pickup, high], [])
