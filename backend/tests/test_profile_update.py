from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from main import app


ACCOUNT_A = "00000000-0000-0000-0000-000000000001"
ACCOUNT_B = "00000000-0000-0000-0000-000000000002"


class ProfileUpdate(TestCase):
    def test_patches_only_the_owned_row_when_data_api_requires_a_filter(self):
        profiles = {ACCOUNT_A: "Akun A", ACCOUNT_B: "Akun B"}

        async def data_api(method, url, *, params, headers, **kwargs):
            self.assertTrue(url.endswith("/rest/v1/profiles"))
            self.assertEqual(headers["apikey"], "sb_publishable_fixture")
            account = {"Bearer account-a": ACCOUNT_A, "Bearer account-b": ACCOUNT_B}[headers["Authorization"]]
            if method == "GET":
                return httpx.Response(200, json=[{"id": account}] if params["select"] == "id"
                                      else [{"display_name": profiles[account]}])
            if "id" not in params:
                return httpx.Response(400, json={"code": "21000", "message": "UPDATE requires a WHERE clause"})
            self.assertEqual(params, {"select": "display_name", "id": f"eq.{account}"})
            self.assertEqual(headers["Prefer"], "return=representation")
            self.assertEqual(kwargs["json"], {"display_name": "Nama Baru"})
            profiles[account] = kwargs["json"]["display_name"]
            return httpx.Response(200, json=[{"display_name": profiles[account]}])

        with (
            patch.dict("os.environ", {"SUPABASE_URL": "https://fixture.test", "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_fixture"}),
            patch("main.send_upstream", side_effect=data_api),
            TestClient(app) as client,
        ):
            account_b = {"Authorization": "Bearer account-b"}
            response = client.patch("/api/profile", headers=account_b, json={"display_name": "  Nama Baru  "})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json(), {"display_name": "Nama Baru"})
            self.assertEqual(client.get("/api/profile", headers=account_b).json(), {"display_name": "Nama Baru"})
            self.assertEqual(client.get("/api/profile", headers={"Authorization": "Bearer account-a"}).json(),
                             {"display_name": "Akun A"})

    def test_rejects_account_id_in_update(self):
        with TestClient(app) as client, patch("main.request_supabase") as request:
            response = client.patch("/api/profile", headers={"Authorization": "Bearer account-b"},
                                    json={"display_name": "Nama Baru", "id": "account-a"})
            self.assertEqual(response.status_code, 422)
            request.assert_not_called()

    def test_missing_profile_does_not_attempt_a_write(self):
        with TestClient(app) as client, patch(
            "main.request_supabase", return_value=httpx.Response(200, json=[]),
        ) as request:
            response = client.patch("/api/profile", headers={"Authorization": "Bearer account-b"},
                                    json={"display_name": "Nama Baru"})
            self.assertEqual(response.status_code, 404)
            request.assert_called_once_with("GET", "profiles", "account-b", {"select": "id"})

    def test_empty_patch_response_on_visible_profile_reports_denied_update(self):
        visible = httpx.Response(200, json=[{"id": ACCOUNT_B}])
        with TestClient(app) as client, patch(
            "main.request_supabase", side_effect=[visible, httpx.Response(200, json=[]), visible],
        ):
            response = client.patch("/api/profile", headers={"Authorization": "Bearer account-b"},
                                    json={"display_name": "Nama Baru"})
        self.assertEqual(response.status_code, 403)
