import asyncio
import os
from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from main import app


class UpstreamConnections(TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
        }))
        self.requests = []
        self.outcomes = []
        self.pool = httpx.AsyncClient(transport=httpx.MockTransport(self.respond))
        self.factory = self.enterContext(patch("main.httpx.AsyncClient", return_value=self.pool))
        self.addCleanup(lambda: self.assertTrue(self.pool.is_closed))
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch("main.SUPABASE_RETRY_DELAY", 0.001))

    async def respond(self, request):
        self.requests.append(request)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, type):
            raise outcome("private transport detail", request=request)
        if outcome == "stall":
            await asyncio.sleep(1)
        return httpx.Response(outcome, json=[], headers={"Set-Cookie": "test=private; Path=/"})

    def profile(self, token="account-b"):
        return self.client.get("/api/profile", headers={"Authorization": f"Bearer {token}"})

    def test_recovers_once_and_keeps_credentials_per_request(self):
        self.outcomes = [httpx.ConnectError, 200, 200]
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            self.assertEqual(self.profile().status_code, 200)
        self.assertIn("rangkai_retry stage=supabase.profiles error_type=ConnectError attempt=2", logs.output[0])
        self.assertEqual(self.profile("account-a").status_code, 200)
        self.assertEqual([request.headers["Authorization"] for request in self.requests], [
            "Bearer account-b", "Bearer account-b", "Bearer account-a",
        ])
        self.assertTrue(all(request.headers["apikey"] == "sb_publishable_test" for request in self.requests))
        self.assertTrue(all("cookie" not in request.headers for request in self.requests))
        self.factory.assert_called_once()
        self.assertFalse(self.pool.is_closed)

    def test_connect_failure_is_retried_only_once(self):
        self.outcomes = [httpx.ConnectTimeout, httpx.ConnectError]
        with self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            self.assertEqual(self.profile().status_code, 502)
        self.assertEqual(len(self.requests), 2)
        self.assertIn("error_type=ConnectTimeout attempt=2", logs.output[0])
        self.assertIn("rangkai_failure stage=supabase.profiles error_type=ConnectError", logs.output[1])
        self.assertNotIn("private transport detail", str(logs.output))

    def test_retry_is_bounded_by_the_total_read_deadline(self):
        self.outcomes = [httpx.ConnectError, "stall"]
        with patch("main.SUPABASE_TIMEOUT", 0.06), self.assertLogs("uvicorn.error.rangkai", level="WARNING") as logs:
            self.assertEqual(self.profile().status_code, 502)
        self.assertEqual(len(self.requests), 2)
        self.assertIn("error_type=RequestDeadlineExceeded", logs.output[-1])

    def test_skips_retry_without_time_for_the_delay(self):
        self.outcomes = [httpx.ConnectTimeout]
        with patch("main.SUPABASE_RETRY_DELAY", 8.0), self.assertLogs("uvicorn.error.rangkai", level="WARNING"):
            self.assertEqual(self.profile().status_code, 502)
        self.assertEqual(len(self.requests), 1)

    def test_does_not_retry_auth_rejections_or_read_timeout(self):
        for outcome, status in [(401, 401), (403, 403), (httpx.ReadTimeout, 502)]:
            with self.subTest(outcome=outcome), self.assertLogs("uvicorn.error.rangkai", level="WARNING"):
                self.outcomes = [outcome]
                self.requests.clear()
                self.assertEqual(self.profile().status_code, status)
                self.assertEqual(len(self.requests), 1)

    def test_does_not_retry_calendar_writes(self):
        headers = {"Authorization": "Bearer account-b"}
        start, end = "2026-12-11T16:00:00+07:00", "2026-12-11T17:00:00+07:00"
        requests = {
            "/api/fixed-agenda": {"title": "Agenda demo", "starts_at": start, "ends_at": end},
            "/api/personal-tasks/e1000000-0000-0000-0000-000000000001/schedule": {
                "slots": [{"starts_at": start, "ends_at": end}],
            },
        }
        for path, payload in requests.items():
            with self.subTest(path=path), self.assertLogs("uvicorn.error.rangkai", level="WARNING"):
                self.outcomes = [httpx.ConnectError]
                self.requests.clear()
                self.assertEqual(self.client.post(path, headers=headers, json=payload).status_code, 502)
                self.assertEqual([request.method for request in self.requests], ["POST"])
