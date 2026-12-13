from datetime import datetime
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo

import httpx
from fastapi.testclient import TestClient

from main import app


TASK = "eee00000-0000-4000-8000-000000000001"
FIRST = "eee00000-0000-4000-8000-000000000002"
SECOND = "eee00000-0000-4000-8000-000000000003"
OTHER = "eee00000-0000-4000-8000-000000000004"
ZONE = "Asia/Makassar"
PATH = f"/api/personal-tasks/{TASK}"
OWNER = {"Authorization": "Bearer fixture-a"}
OTHER_ACCOUNT = {"Authorization": "Bearer fixture-b"}


def session(id_, day, start="10:00", end="11:00"):
    return {
        "id": id_, "personal_task_id": TASK,
        "starts_at": f"2026-12-{day}T{start}:00+08:00", "ends_at": f"2026-12-{day}T{end}:00+08:00",
    }


def window(first, last, start="10:00", end="12:00"):
    return {"start_date": f"2026-12-{first}", "end_date": f"2026-12-{last}", "available_from": start,
            "available_until": end, "time_zone": ZONE}


class PersonalScheduleManagement(TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch.dict("os.environ", {"SUPABASE_URL": "https://example.invalid", "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test"}))
        self.enterContext(patch("main.send_upstream", side_effect=self.data_api))
        self.first = session(FIRST, 14)
        self.second = session(SECOND, 15)
        self.saved = [self.first, self.second]
        self.task_count = 2
        self.deadline = None
        self.completed = False
        self.now = datetime.fromisoformat("2026-12-12T00:15:00+07:00")

        test = self

        class FrozenClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return test.now.astimezone(tz)

        self.enterContext(patch("main.datetime", FrozenClock))
        self.agenda = session(OTHER, 14, "12:00", "13:00")
        self.rpc_body = None
        self.edit_body = None
        self.task_deleted = False

    def data_api(self, method, url, *, params, headers, **kwargs):
        auth = headers["Authorization"]
        self.assertIn(auth, (OWNER["Authorization"], OTHER_ACCOUNT["Authorization"]))
        owner = auth == OWNER["Authorization"]
        if url.endswith("/personal_tasks"):
            if method == "DELETE":
                self.assertEqual(params["id"], f"eq.{TASK}")
                self.assertEqual(headers["Prefer"], "return=representation")
                self.assertIsNone(kwargs.get("json"))
                if not owner or self.task_deleted:
                    return httpx.Response(200, json=[])
                self.task_deleted = True
                self.saved.clear()
                return httpx.Response(200, json=[{
                    "id": TASK, "title": "Tugas uji", "duration_minutes": 60, "due_at": self.deadline,
                    "session_count": self.task_count, "priority": "medium", "completed": self.completed,
                }])
            return httpx.Response(200, json=[{
                "id": TASK, "title": "Tugas uji", "duration_minutes": 60, "due_at": self.deadline,
                "session_count": self.task_count, "priority": "medium", "completed": self.completed,
            }] if owner and not self.task_deleted else [])
        if url.endswith("/calendar_slots"):
            if not owner:
                return httpx.Response(200, json=[])
            if "personal_task_id" in params["select"]:
                return httpx.Response(200, json=self.saved)
            return httpx.Response(200, json=sorted([*self.saved, self.agenda], key=lambda row: row["starts_at"]))
        if url.endswith("/rpc/save_personal_task_schedule"):
            return httpx.Response(409, json={"code": "PT409", "message": "slot_expired"})
        if url.endswith("/rpc/rangkai_personal_edit_task"):
            if not owner:
                return httpx.Response(404, json={"code": "PT404", "message": "task_not_found"})
            if self.saved:
                return httpx.Response(409, json={"code": "PT409", "message": "task_already_scheduled"})
            self.edit_body = kwargs["json"]
            return httpx.Response(200, json=[{
                "id": TASK, "completed": self.completed,
                **{key.removeprefix("p_"): value for key, value in self.edit_body.items() if key != "p_task_id"},
            }])
        self.assertTrue(url.endswith("/rpc/change_personal_task_session"))
        self.assertEqual(method, "POST")
        self.rpc_body = kwargs["json"]
        if not owner:
            return httpx.Response(404, json={"code": "PT404", "message": "task_not_found"})
        if self.rpc_body["p_replacement"] is not None:
            return httpx.Response(409, json={"code": "23P01", "message": "private calendar data"})
        self.saved = [row for row in self.saved if row["id"] != self.rpc_body["p_session_id"]]
        return httpx.Response(200, json={
            "session": None, "scheduled_sessions": len(self.saved), "first_scheduled_at": self.saved[0]["starts_at"],
        })

    def propose(self, bounds, *, headers=OWNER, current=None):
        return self.client.post(f"{PATH}/schedule/{FIRST}/slot-suggestion", headers=headers,
                                json={"current": current or self.first, "window": bounds})

    def test_owner_removes_task_and_list_updates_while_other_account_sees_no_match(self):
        self.assertEqual(self.client.delete(PATH, headers=OTHER_ACCOUNT).status_code, 404)
        self.assertEqual(len(self.saved), 2)
        response = self.client.delete(PATH, headers=OWNER)
        self.assertEqual((response.status_code, response.content), (204, b""))
        self.assertEqual(self.client.get("/api/personal-tasks", headers=OWNER).json(), [])
        self.assertEqual(self.client.delete(PATH, headers=OWNER).status_code, 404)
        self.assertEqual(self.saved, [])

    def test_delete_transport_failure_is_reported_and_not_retried(self):
        with patch("main.send_upstream", side_effect=httpx.ConnectError("fixture")) as upstream:
            self.assertEqual(self.client.delete(PATH, headers=OWNER).status_code, 502)
        upstream.assert_awaited_once()
        self.assertFalse(self.task_deleted)
        self.assertEqual(len(self.saved), 2)

    def test_move_search_only_ignores_the_selected_session(self):
        response = self.propose(window(14, 14, "10:15", "12:00"))
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["time_zone"], ZONE)
        self.assertEqual(datetime.fromisoformat(result["slots"][0]["starts_at"]), datetime.fromisoformat("2026-12-14T10:15+08:00"))
        self.assertEqual(self.propose(window(15, 15)).json()["slots"], [])
        self.assertEqual(self.propose(window(14, 14, "12:00", "13:00")).json()["slots"], [])
        stale = self.first | {"starts_at": "2026-12-14T09:00+08:00"}
        self.assertEqual(self.propose(window(14, 14), current=stale).status_code, 409)

    def test_calendar_conflict_is_409_and_search_snapshot_is_forwarded(self):
        expected = self.propose(window(14, 14, "10:15", "12:00")).json()["slots"][0]
        response = self.client.post(f"{PATH}/schedule/{FIRST}/move", headers=OWNER,
                                    json={"current": self.first, "replacement": expected, "time_zone": ZONE})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "calendar_conflict")
        self.assertIn("Jadwal lama tetap tersimpan", response.json()["detail"]["message"])
        self.assertEqual(self.rpc_body["p_time_zone"], ZONE)
        self.assertEqual(self.rpc_body["p_current"]["starts_at"], self.first["starts_at"])

    def test_single_session_move_reuses_the_inclusive_start_window(self):
        self.task_count = 1
        self.saved = [self.first]
        earliest = "2026-12-14T10:30:00+08:00"
        response = self.propose({"earliest_start": earliest, "latest_start": earliest, "time_zone": ZONE})
        self.assertEqual(response.status_code, 200, response.text)
        suggested, = response.json()["slots"]
        self.assertEqual(datetime.fromisoformat(suggested["starts_at"]), datetime.fromisoformat(earliest))

    def test_single_task_repeats_the_start_bounds_on_each_selected_date(self):
        self.task_count = 1
        self.saved = []
        bounds = window(14, 15, "12:00", "12:00") | {"start_only": True}
        response = self.client.post(f"{PATH}/slot-suggestion", headers=OWNER, json=bounds)
        self.assertEqual(response.status_code, 200, response.text)
        chosen, = response.json()["slots"]
        self.assertEqual(datetime.fromisoformat(chosen["starts_at"]), datetime.fromisoformat("2026-12-15T12:00+08:00"))
        self.assertEqual(datetime.fromisoformat(chosen["ends_at"]), datetime.fromisoformat("2026-12-15T13:00+08:00"))
        self.deadline = "2026-12-15T12:59+08:00"
        limited = self.client.post(f"{PATH}/slot-suggestion", headers=OWNER, json=bounds)
        self.assertEqual(limited.json()["slots"], [])

    def test_multi_task_still_requires_the_whole_session_within_available_hours(self):
        bounds = window(14, 14, "10:00", "10:30")
        self.assertEqual(self.propose(bounds).json()["slots"], [])
        self.assertEqual(self.propose(bounds | {"start_only": True}).status_code, 422)

    def test_cancel_one_and_find_only_the_missing_session_on_an_unused_local_date(self):
        cancelled = self.client.post(f"{PATH}/schedule/{FIRST}/cancel", headers=OWNER, json={"current": self.first})
        self.assertEqual(cancelled.status_code, 200)
        self.assertIsNone(self.rpc_body["p_replacement"])
        self.assertEqual(cancelled.json()["scheduled_sessions"], 1)
        self.assertEqual(self.client.get(f"{PATH}/schedule", headers=OWNER).json(), [self.second])
        response = self.client.post(f"{PATH}/slot-suggestion", headers=OWNER, json=window(15, 16))
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["requested_sessions"], 1)
        self.assertEqual(datetime.fromisoformat(result["slots"][0]["starts_at"]), datetime.fromisoformat("2026-12-16T10:00+08:00"))

    def test_other_account_cannot_read_search_move_or_cancel(self):
        self.assertEqual(self.client.get(f"{PATH}/schedule", headers=OTHER_ACCOUNT).status_code, 404)
        self.assertEqual(self.propose(window(14, 14), headers=OTHER_ACCOUNT).status_code, 404)
        for action, body in (("cancel", {"current": self.first}),
                             ("move", {"current": self.first, "replacement": self.second, "time_zone": ZONE})):
            response = self.client.post(f"{PATH}/schedule/{FIRST}/{action}", headers=OTHER_ACCOUNT, json=body)
            self.assertEqual(response.status_code, 404)

    def test_edit_reuses_task_validation_and_preserves_status(self):
        self.saved = []
        self.completed = True
        body = {"title": " Koreksi ", "duration_minutes": 90, "due_at": None, "session_count": 2, "priority": "high"}
        for invalid in ({"duration_minutes": 0}, {"session_count": 0}, {"completed": False}, {"owner_id": OTHER}):
            self.assertEqual(self.client.patch(PATH, headers=OWNER, json=body | invalid).status_code, 422)
        self.assertEqual(self.client.patch(PATH, headers=OTHER_ACCOUNT, json=body).status_code, 404)
        response = self.client.patch(PATH, headers=OWNER, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), body | {"title": "Koreksi", "id": TASK, "completed": True})
        self.assertEqual(self.edit_body, {"p_task_id": TASK, "p_title": "Koreksi", "p_duration_minutes": 90,
                                         "p_due_at": None, "p_session_count": 2, "p_priority": "high"})

    def test_conflict_routes_an_open_edit_to_manage_schedule(self):
        body = {"title": "Edit terlambat", "duration_minutes": 60, "session_count": 2, "priority": "medium"}
        response = self.client.patch(PATH, headers=OWNER, json=body)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "task_already_scheduled")
        self.assertIn("Kelola jadwal", response.json()["detail"]["message"])
        self.assertIsNone(self.edit_body)

    def find_today(self, start="00:00", end="13:00", zone="Asia/Jakarta"):
        self.task_count = 1
        self.saved = []
        response = self.client.post(f"{PATH}/slot-suggestion", headers=OWNER,
                                    json=window(12, 12, start, end) | {"time_zone": zone})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_search_skips_past_minutes_including_seconds_and_honors_active_zone(self):
        expected = datetime.fromisoformat("2026-12-12T00:15+07:00")
        result = self.find_today(end="01:20")
        self.assertEqual(datetime.fromisoformat(result["slot"]["starts_at"]), expected)
        self.assertEqual(datetime.fromisoformat(result["slot"]["ends_at"]).strftime("%H:%M"), "18:15")
        self.assertEqual(result["notice"], "Bagian yang sudah lewat dilewati.")
        self.now = self.now.replace(second=30)
        result = self.find_today(end="02:20", zone=ZONE)
        chosen = datetime.fromisoformat(result["slot"]["starts_at"])
        self.assertEqual(chosen, expected.replace(minute=16))
        self.assertEqual(result["time_zone"], ZONE)

    def test_past_window_and_short_remaining_time_are_distinguished(self):
        past = self.find_today(end="00:10")
        self.assertEqual(past["slots"], [])
        self.assertIn("Pilih rentang baru", past["message"])
        short = self.find_today(end="01:00")
        self.assertEqual(short["slots"], [])
        self.assertIn("sesi 60 menit tidak muat", short["message"])
        exact = self.find_today(end="01:15")
        self.assertEqual(len(exact["slots"]), 1)

    def test_overdue_and_completed_tasks_do_not_get_suggestions(self):
        self.deadline = "2026-12-11T23:00:00+07:00"
        result = self.find_today()
        self.assertEqual(result["slots"], [])
        self.assertIn("Deadline tugas sudah lewat", result["message"])
        self.completed = True
        result = self.find_today()
        self.assertEqual(result["slots"], [])
        self.assertIn("Tugas ini sudah selesai", result["message"])

    def test_conflict_when_a_proposed_slot_expires_before_save(self):
        result = self.find_today(end="01:15")
        self.now = self.now.replace(minute=16)
        response = self.client.post(f"{PATH}/schedule", headers=OWNER, json={"slots": result["slots"]})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "slot_expired")

    def test_clipped_range_prefers_the_next_local_hour_in_wib_and_wita(self):
        self.now = self.now.replace(minute=35)
        for zone, expected in (("Asia/Jakarta", ("01:00", "02:00")), (ZONE, ("02:00", "03:00"))):
            with self.subTest(zone=zone):
                chosen = self.find_today(zone=zone)["slot"]
                actual = tuple(datetime.fromisoformat(chosen[key]).astimezone(ZoneInfo(zone)).strftime("%H:%M")
                               for key in ("starts_at", "ends_at"))
                self.assertEqual(actual, expected)

    def test_busy_next_hour_falls_back_to_an_exact_minute(self):
        self.now = self.now.replace(minute=35)
        self.agenda = session(OTHER, 12, "02:00", "02:07")  # 01:00–01:07 WIB
        chosen = self.find_today()["slot"]
        self.assertEqual(datetime.fromisoformat(chosen["starts_at"]), datetime.fromisoformat("2026-12-12T01:07+07:00"))

    def test_explicit_future_start_keeps_its_minute(self):
        self.now = self.now.replace(minute=35)
        chosen = self.find_today(start="14:07", end="16:00")["slot"]
        self.assertEqual(datetime.fromisoformat(chosen["starts_at"]), datetime.fromisoformat("2026-12-12T14:07+07:00"))

    def test_falls_back_before_deadline_and_keeps_the_number_of_sessions(self):
        self.now = self.now.replace(minute=35)
        self.deadline = "2026-12-12T01:35:00+07:00"
        chosen = self.find_today()["slot"]
        self.assertEqual(datetime.fromisoformat(chosen["starts_at"]), self.now)
        self.assertEqual(datetime.fromisoformat(chosen["ends_at"]), datetime.fromisoformat(self.deadline))
        self.deadline = None
        self.task_count = 2
        response = self.client.post(f"{PATH}/slot-suggestion", headers=OWNER,
                                    json=window(12, 13, "00:00", "01:40") | {"time_zone": "Asia/Jakarta"})
        self.assertEqual(response.status_code, 200, response.text)
        slots = response.json()["slots"]
        self.assertEqual([datetime.fromisoformat(slot["starts_at"]) for slot in slots], [
            self.now, datetime.fromisoformat("2026-12-13T00:00+07:00"),
        ])
