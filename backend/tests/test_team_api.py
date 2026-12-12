from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from main import app


TEAM = "11111111-1111-4111-8111-111111111111"
LEADER = "22222222-2222-4222-8222-222222222222"
MEMBER = "33333333-3333-4333-8333-333333333333"
PROPOSAL = "44444444-4444-4444-8444-444444444444"
TASK = "55555555-5555-4555-8555-555555555555"
ITEM = "66666666-6666-4666-8666-666666666666"
READER = "77777777-7777-4777-8777-777777777777"
URL = f"/api/teams/{TEAM}/proposals/{PROPOSAL}/decision"
TASK_URL = f"/api/teams/{TEAM}/tasks/{TASK}"
ASSIGNMENT = {"request_id": TASK, "assignee_id": MEMBER, "title": "Tugas uji", "duration_minutes": 60,
              "due_at": "2026-12-15T14:00:00+08:00", "priority": "high"}


class TeamDecisions(TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch.dict("os.environ", {"SUPABASE_URL": "https://example.invalid", "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test"}))
        self.calls = []
        self.assigned = set()
        self.activity = False
        self.deadline_only = False
        self.cancelled_at = None
        self.enterContext(patch("main.send_upstream", side_effect=self.database))

    def database(self, method, url, *, headers, json, **kwargs):
        token = headers["Authorization"]
        action = url.rsplit("/rangkai_team_", 1)[-1]
        self.calls.append((token, action, json))
        if token == "Bearer outside":
            return httpx.Response(403, json={"code": "PT403", "message": "internal message"})
        if action in ("notifications", "read_all_notifications"):
            items = [{
                "id": id_, "team_id": TEAM, "team_name": "Tim Uji", "task_id": TASK,
                "task_title": "Tugas uji", "source_id": TASK, "kind": kind, "status": status,
                "created_at": "2026-12-13T10:00:00+07:00", "read_at": None,
            } for id_, kind, status in ((PROPOSAL, "assignment", "assigned"), (ITEM, "task_cancelled", "cancelled"))]
            if action == "read_all_notifications":
                for item in items:
                    item["read_at"] = item["created_at"]
            return httpx.Response(200, json={"unread_count": sum(item["read_at"] is None for item in items), "items": items})
        role = "leader" if token == "Bearer leader" else "member"
        if action == "detail":
            actor = LEADER if role == "leader" else READER if token == "Bearer reader" else MEMBER
            return httpx.Response(200, json={
                "id": TEAM, "role": role, "name": "Tim Uji", "invite_code": None, "user_id": actor, "members": [],
                "project_note": "Catatan Tim", "tasks": [{
                    "id": TASK, "assignee_id": MEMBER, "title": "Tugas uji",
                    "duration_minutes": None if self.deadline_only else 60,
                    "due_at": "2026-12-15T14:00+08:00", "priority": "high", "slot": None, "proposals": [],
                    "work_status": "not_started", "cancelled_at": self.cancelled_at,
                    "checklist": [{"id": ITEM, "title": "Siapkan demo", "completed": True}],
                }],
            })
        if action in ("status", "checklist", "note"):
            return httpx.Response(204)
        if action in ("edit_task", "delete_task", "cancel_task"):
            self.assertEqual(json["p_task"], TASK)
            if action == "delete_task" and self.activity:
                return httpx.Response(409, json={"code": "PT409", "message": "team_task_has_proposals"})
            if action == "cancel_task":
                self.cancelled_at = "2026-12-11T15:00:00+07:00"
            return httpx.Response(204)
        if action == "assign":
            self.assertEqual(token, "Bearer leader")
            self.assertEqual(json["p_assignee"], MEMBER)
            request_id = json["p_request"]
            if request_id not in self.assigned:
                self.assigned.add(request_id)
                raise httpx.ReadTimeout("fixture: response lost after commit")
            return httpx.Response(200, json=request_id)
        self.assertEqual(action, "decide")
        self.assertEqual(token, "Bearer leader")
        return httpx.Response(200, json="conflict" if json["p_approve"] else "rejected")

    def test_member_and_outside_account_cannot_call_database_decision(self):
        for role in ("member", "outside"):
            with self.subTest(role=role):
                response = self.client.post(URL, headers={"Authorization": f"Bearer {role}"}, json={"approve": True})
                self.assertEqual(response.status_code, 403)
                self.assertNotIn("internal message", response.text)
        self.assertEqual([action for _, action, _ in self.calls], ["detail", "detail"])

    def test_decision_uses_leader_token_and_returns_only_status(self):
        response = self.client.post(URL, headers={"Authorization": "Bearer leader"}, json={"approve": True})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), "conflict")
        self.assertEqual(self.calls[-1], ("Bearer leader", "decide", {"p_team": TEAM, "p_proposal": PROPOSAL, "p_approve": True}))

    def test_assignment_forwards_request_id_on_retry_after_timeout(self):
        url = f"/api/teams/{TEAM}/tasks"
        leader = {"Authorization": "Bearer leader"}
        self.assertEqual(self.client.post(url, headers=leader, json=ASSIGNMENT).status_code, 502)
        retry = self.client.post(url, headers=leader, json=ASSIGNMENT)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json(), TASK)
        self.assertEqual(self.assigned, {TASK})
        forwarded = [values for _, action, values in self.calls if action == "assign"]
        self.assertEqual(len(forwarded), 2)
        self.assertEqual(forwarded[0], forwarded[1])

    def test_assignment_requires_a_request_id_and_leader_role(self):
        url = f"/api/teams/{TEAM}/tasks"
        without_id = {key: value for key, value in ASSIGNMENT.items() if key != "request_id"}
        self.assertEqual(self.client.post(url, headers={"Authorization": "Bearer leader"}, json=without_id).status_code, 422)
        self.assertEqual(self.client.post(url, headers={"Authorization": "Bearer member"}, json=ASSIGNMENT).status_code, 403)
        self.assertEqual(self.assigned, set())

    def test_inbox_exposes_responsibility_notifications_using_the_session(self):
        response = self.client.get("/api/teams/notifications", headers={"Authorization": "Bearer member"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["unread_count"], 2)
        self.assertEqual([(row["kind"], row["status"]) for row in response.json()["items"]],
                         [("assignment", "assigned"), ("task_cancelled", "cancelled")])
        self.assertEqual(self.calls[-1], ("Bearer member", "notifications", {}))

    def test_read_all_uses_only_session_identity(self):
        response = self.client.post("/api/teams/notifications/read-all", headers={"Authorization": "Bearer member"},
                                    json={"recipient_id": LEADER})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["unread_count"], 0)
        self.assertTrue(all(item["read_at"] for item in response.json()["items"]))
        self.assertEqual(self.calls, [("Bearer member", "read_all_notifications", {})])

    def test_deadline_only_assignment_and_proposal_guard(self):
        url = f"/api/teams/{TEAM}/tasks"
        headers = {"Authorization": "Bearer leader"}
        body = {key: value for key, value in ASSIGNMENT.items() if key != "duration_minutes"}
        self.assigned.add(TASK)
        self.assertEqual(self.client.post(url, headers=headers, json={**body, "duration_minutes": 0}).status_code, 422)
        self.assertEqual(self.client.post(url, headers=headers, json=body).status_code, 200)
        self.assertIsNone(self.calls[-1][2]["p_duration"])
        self.deadline_only = True
        result = self.client.post(TASK_URL + "/proposals", headers={"Authorization": "Bearer member"},
                                  json={"starts_at": "2026-12-15T10:00:00+08:00"})
        self.assertEqual(result.status_code, 422)
        self.assertIn("tidak memerlukan slot", result.json()["detail"])
        self.assertEqual(self.calls[-1][1], "detail")

    def test_cancel_requires_leader_and_returns_current_task_state(self):
        self.assertEqual(self.client.post(TASK_URL + "/cancel", headers={"Authorization": "Bearer member"}, json={}).status_code, 403)
        response = self.client.post(TASK_URL + "/cancel", headers={"Authorization": "Bearer leader"}, json={})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["tasks"][0]["cancelled_at"])
        self.assertEqual([action for _, action, _ in self.calls], ["detail", "detail", "cancel_task", "detail"])

    def test_task_management_requires_team_leader_and_task_in_team(self):
        text = {"title": "Judul baru", "description": "Deskripsi"}
        for token in ("member", "reader", "outside"):
            headers = {"Authorization": f"Bearer {token}"}
            self.assertEqual(self.client.post(TASK_URL + "/edit", headers=headers, json=text).status_code, 403)
            self.assertEqual(self.client.post(TASK_URL + "/delete", headers=headers, json={}).status_code, 403)
        headers = {"Authorization": "Bearer leader"}
        self.assertEqual(self.client.post(f"/api/teams/{TEAM}/tasks/{ITEM}/delete", headers=headers, json={}).status_code, 404)
        self.assertTrue(all(action == "detail" for _, action, _ in self.calls))

    def test_edit_validates_scope_and_delete_reports_late_activity(self):
        headers = {"Authorization": "Bearer leader"}
        text = {"title": " Judul baru ", "description": " Deskripsi "}
        self.assertEqual(self.client.post(TASK_URL + "/edit", headers=headers, json={**text, "duration_minutes": 30}).status_code, 422)
        self.assertEqual(self.client.post(TASK_URL + "/edit", headers=headers, json=text).status_code, 204)
        self.assertEqual(self.calls[-1][1:], ("edit_task", {
            "p_team": TEAM, "p_task": TASK, "p_title": "Judul baru", "p_description": "Deskripsi",
        }))
        self.activity = True
        response = self.client.post(TASK_URL + "/delete", headers=headers, json={})
        self.assertEqual(response.status_code, 409)
        self.assertIn("riwayat usulan", response.json()["detail"])
        self.activity = False
        self.assertEqual(self.client.post(TASK_URL + "/delete", headers=headers, json={}).status_code, 204)

    def test_members_read_progress_but_only_editors_write(self):
        reader = {"Authorization": "Bearer reader"}
        snapshot = self.client.get(f"/api/teams/{TEAM}", headers=reader).json()
        self.assertEqual(snapshot["project_note"], "Catatan Tim")
        self.assertEqual(snapshot["tasks"][0]["work_status"], "not_started")
        self.assertTrue(snapshot["tasks"][0]["checklist"][0]["completed"])
        for path, body in (("/status", {"status": "done"}), ("/checklist", {"title": "Another"}),
                           (f"/checklist/{ITEM}", {"completed": False}), (f"/checklist/{ITEM}/delete", {})):
            self.assertEqual(self.client.post(TASK_URL + path, headers=reader, json=body).status_code, 403)
        self.assertTrue(all(action == "detail" for _, action, _ in self.calls))
        self.assertEqual(self.client.get(f"/api/teams/{TEAM}", headers={"Authorization": "Bearer outside"}).status_code, 403)

    def test_assignee_and_leader_forward_changes_with_their_session(self):
        member = {"Authorization": "Bearer member"}
        leader = {"Authorization": "Bearer leader"}
        note_url = f"/api/teams/{TEAM}/note"
        self.assertEqual(self.client.post(note_url, headers=member, json={"note": "blocked"}).status_code, 403)
        self.assertEqual(self.client.post(note_url, headers=leader, json={"note": "A new note"}).status_code, 204)
        self.assertEqual(self.calls[-1], ("Bearer leader", "note", {"p_team": TEAM, "p_note": "A new note"}))
        self.assertEqual(self.client.post(TASK_URL + "/status", headers=member, json={"status": "done"}).status_code, 204)
        self.assertEqual(self.calls[-1], ("Bearer member", "status", {"p_team": TEAM, "p_task": TASK, "p_status": "done"}))
        self.assertEqual(self.client.post(TASK_URL + f"/checklist/{ITEM}", headers=member, json={"completed": False}).status_code, 204)
        self.assertEqual(self.calls[-1][2]["p_completed"], False)
