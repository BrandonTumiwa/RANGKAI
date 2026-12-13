import json
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from main import PersonalTask, app


class FixedAgendaMutation(TestCase):
    agenda_id = "00000000-0000-0000-0000-000000000101"
    path = f"/api/fixed-agenda/{agenda_id}"
    payload = {"title": "Agenda UAT", "starts_at": "2026-12-15T14:00:00+08:00",
               "ends_at": "2026-12-15T15:00:00+08:00"}
    headers = {"Authorization": "Bearer account-a"}

    def setUp(self):
        self.requests = []
        self.enterContext(patch.dict("os.environ", {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
        }))
        self.pool = httpx.AsyncClient(transport=httpx.MockTransport(self.respond))
        self.enterContext(patch("main.httpx.AsyncClient", return_value=self.pool))
        self.client = self.enterContext(TestClient(app))

    def respond(self, request):
        self.requests.append(request)
        return self.response

    def test_edit_and_delete_scope_the_mutation_and_forward_session(self):
        row = {"id": self.agenda_id, **self.payload}
        self.response = httpx.Response(200, json=[row])
        edited = self.client.patch(self.path, json=self.payload, headers=self.headers)
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["id"], self.agenda_id)
        self.response = httpx.Response(200, json=[row])
        deleted = self.client.delete(self.path, headers=self.headers)
        self.assertEqual((deleted.status_code, deleted.content), (204, b""))
        self.assertEqual([request.method for request in self.requests], ["PATCH", "DELETE"])
        self.assertEqual(json.loads(self.requests[0].content), self.payload)
        for request in self.requests:
            self.assertEqual(request.url.path, "/rest/v1/calendar_slots")
            self.assertEqual(request.url.params["id"], f"eq.{self.agenda_id}")
            self.assertEqual(request.url.params["kind"], "eq.fixed_agenda")
            self.assertEqual(request.headers["Authorization"], "Bearer account-a")
            self.assertEqual(request.headers["Prefer"], "return=representation")

    def test_edit_maps_overlap_and_validates_times_before_upstream(self):
        self.response = httpx.Response(409, json={"code": "23P01", "message": "private database detail"})
        conflict = self.client.patch(self.path, json=self.payload, headers=self.headers)
        self.assertEqual(conflict.status_code, 409)
        self.assertIn("bertumpang tindih", conflict.json()["detail"])
        self.assertNotIn("private database detail", conflict.text)
        invalid = self.client.patch(self.path, json={**self.payload, "ends_at": self.payload["starts_at"]},
                                    headers=self.headers)
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(len(self.requests), 1)

    def test_rls_hidden_row_and_other_kinds_are_reported_as_not_found(self):
        self.response = httpx.Response(200, json=[])
        headers = {"Authorization": "Bearer account-b"}
        self.assertEqual(self.client.patch(self.path, json=self.payload, headers=headers).status_code, 404)
        self.response = httpx.Response(200, json=[])
        self.assertEqual(self.client.delete(self.path, headers=headers).status_code, 404)

    def test_search_considers_the_agenda_until_it_is_removed(self):
        task = PersonalTask(id="00000000-0000-0000-0000-000000000102", title="Belajar",
                            duration_minutes=60, due_at=None, priority="medium")
        start = (datetime.now(timezone.utc) + timedelta(days=2)).replace(hour=6, minute=0, second=0, microsecond=0)
        end = start + timedelta(hours=1)
        agenda = {"id": self.agenda_id, "title": "Agenda UAT", "starts_at": start.isoformat(), "ends_at": end.isoformat()}
        params = {"earliest_start": start.isoformat(), "latest_start": start.isoformat(), "time_zone": "Asia/Makassar"}
        path = f"/api/personal-tasks/{task.id}/slot-suggestion"
        with patch("main.get_personal_task", return_value=task):
            self.response = httpx.Response(200, json=[agenda])
            occupied = self.client.get(path, params=params, headers=self.headers)
            self.assertEqual(occupied.status_code, 200, occupied.text)
            self.assertEqual(occupied.json()["slots"], [])
            self.response = httpx.Response(200, json=[agenda])
            self.assertEqual(self.client.delete(self.path, headers=self.headers).status_code, 204)
            self.response = httpx.Response(200, json=[])
            available = self.client.get(path, params=params, headers=self.headers)
        self.assertEqual(available.status_code, 200, available.text)
        self.assertEqual(datetime.fromisoformat(available.json()["slots"][0]["starts_at"]), start)
