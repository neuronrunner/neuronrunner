from unittest.mock import MagicMock, patch

import requests
from django.core.cache import cache
from django.test import SimpleTestCase, override_settings

from app.changelog import _cache_keys, _stars_cache_keys


class ChangelogReleasesViewTests(SimpleTestCase):
    def setUp(self):
        cache.clear()

    def tearDown(self):
        cache.clear()

    def _mock_response(self, status_code=200, payload=None, headers=None):
        resp = MagicMock()
        resp.status_code = status_code
        resp.json.return_value = payload if payload is not None else []
        resp.headers = headers or {}
        return resp

    @patch("app.changelog.requests.get")
    def test_fetches_filters_sorts_assets_and_caches_releases(self, mock_get):
        mock_get.return_value = self._mock_response(
            200,
            payload=[
                {
                    "tag_name": "desktop-v0.2.6",
                    "name": "Neuron Runner Desktop v0.2.6",
                    "published_at": "2026-12-28T11:04:30Z",
                    "html_url": "https://github.com/neuronrunner/neuronrunner/releases/tag/desktop-v0.2.6",
                    "body": "## Desktop v0.2.6\n\n- Older note",
                    "draft": False,
                    "prerelease": False,
                },
                {
                    "tag_name": "desktop-v0.2.7",
                    "name": "Neuron Runner Desktop v0.2.7",
                    "published_at": "2027-01-01T13:02:11Z",
                    "html_url": "https://github.com/neuronrunner/neuronrunner/releases/tag/desktop-v0.2.7",
                    "body": "## Desktop v0.2.7\n\n- Newest note",
                    "draft": False,
                    "prerelease": False,
                    "assets": [
                        {
                            "name": "Neuron-Runner-0.2.7-arm64.dmg",
                            "browser_download_url": "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/Neuron-Runner-0.2.7-arm64.dmg",
                        },
                        {
                            "name": "latest-mac.yml",
                            "browser_download_url": "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/latest-mac.yml",
                        },
                    ],
                },
                {
                    "tag_name": "desktop-v0.2.8",
                    "name": "Draft",
                    "published_at": "2027-01-02T00:00:00Z",
                    "body": "Hidden draft",
                    "draft": True,
                    "prerelease": False,
                },
                {
                    "tag_name": "desktop-v0.2.9",
                    "name": "Beta",
                    "published_at": "2027-01-02T00:00:00Z",
                    "body": "Hidden prerelease",
                    "draft": False,
                    "prerelease": True,
                },
                {
                    "tag_name": "nightly-2027",
                    "name": "Nightly",
                    "published_at": "2027-01-02T00:00:00Z",
                    "body": "Invalid tag",
                    "draft": False,
                    "prerelease": False,
                },
            ],
            headers={"ETag": '"abc123"'},
        )

        res1 = self.client.get("/changelog/")
        self.assertEqual(res1.status_code, 200)
        self.assertEqual(res1["X-Changelog-Cache"], "MISS")
        data = res1.json()
        self.assertEqual([r["tag"] for r in data["releases"]], ["desktop-v0.2.7", "desktop-v0.2.6"])
        self.assertIn("Newest note", data["releases"][0]["body"])
        self.assertEqual(
            data["releases"][0]["assets"],
            [
                {
                    "name": "Neuron-Runner-0.2.7-arm64.dmg",
                    "browser_download_url": "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/Neuron-Runner-0.2.7-arm64.dmg",
                }
            ],
        )
        self.assertEqual(mock_get.call_count, 1)

        # Second call hits fresh cache without contacting GitHub
        res2 = self.client.get("/changelog/")
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2["X-Changelog-Cache"], "HIT")
        self.assertEqual(mock_get.call_count, 1)

    @patch("app.changelog.requests.get")
    def test_revalidates_with_etag_on_304(self, mock_get):
        fresh_key, _, _ = _cache_keys("neuronrunner/neuronrunner")
        mock_get.side_effect = [
            self._mock_response(
                200,
                payload=[
                    {
                        "tag_name": "desktop-v0.2.7",
                        "name": "Desktop v0.2.7",
                        "published_at": "2027-01-01T13:02:11Z",
                        "body": "- Feature A",
                    }
                ],
                headers={"ETag": 'W/"etag-1"'},
            ),
            self._mock_response(304),
        ]

        res1 = self.client.get("/changelog/")
        self.assertEqual(res1.status_code, 200)

        cache.delete(fresh_key)
        res2 = self.client.get("/changelog/")
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2["X-Changelog-Cache"], "REVALIDATED")
        self.assertEqual(res2.json()["releases"][0]["tag"], "desktop-v0.2.7")
        second_headers = mock_get.call_args_list[1].kwargs["headers"]
        self.assertEqual(second_headers.get("If-None-Match"), 'W/"etag-1"')

    @patch("app.changelog.requests.get")
    def test_serves_stale_cache_when_github_fails(self, mock_get):
        fresh_key, _, _ = _cache_keys("neuronrunner/neuronrunner")
        mock_get.side_effect = [
            self._mock_response(
                200,
                payload=[
                    {
                        "tag_name": "desktop-v0.2.7",
                        "name": "Desktop v0.2.7",
                        "published_at": "2027-01-01T13:02:11Z",
                        "body": "- Cached body",
                    }
                ],
            ),
            requests.RequestException("rate limited"),
        ]

        self.assertEqual(self.client.get("/changelog/").status_code, 200)
        cache.delete(fresh_key)

        res2 = self.client.get("/changelog/")
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2["X-Changelog-Cache"], "STALE")
        self.assertEqual(res2.json()["releases"][0]["body"], "- Cached body")

    @patch("app.changelog.requests.get")
    def test_returns_502_when_uncached_and_github_unreachable(self, mock_get):
        mock_get.side_effect = requests.RequestException("timeout")
        res = self.client.get("/changelog/")
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()["releases"], [])

    @override_settings(GITHUB_TOKEN="ghp_test_token")
    @patch("app.changelog.requests.get")
    def test_forwards_github_token_when_configured(self, mock_get):
        mock_get.return_value = self._mock_response(200, payload=[])
        res = self.client.get("/changelog/")
        self.assertEqual(res.status_code, 200)
        headers = mock_get.call_args.kwargs["headers"]
        self.assertEqual(headers.get("Authorization"), "Bearer ghp_test_token")

    def test_rejects_post_requests(self):
        self.assertEqual(self.client.post("/changelog/").status_code, 405)
        self.assertEqual(self.client.post("/github-stars/").status_code, 405)

    @patch("app.changelog.requests.get")
    def test_github_stars_caches_revalidates_and_falls_back_to_stale(self, mock_get):
        fresh_key, _, _ = _stars_cache_keys("neuronrunner/neuronrunner")
        mock_get.side_effect = [
            self._mock_response(200, payload={"stargazers_count": 42}, headers={"ETag": '"s1"'}),
            self._mock_response(304),
            requests.RequestException("offline"),
        ]

        res1 = self.client.get("/github-stars/")
        self.assertEqual(res1.status_code, 200)
        self.assertEqual(res1.json()["stars"], 42)
        self.assertEqual(res1["X-GitHub-Stars-Cache"], "MISS")

        # Hit cache
        res2 = self.client.get("/github-stars/")
        self.assertEqual(res2["X-GitHub-Stars-Cache"], "HIT")
        self.assertEqual(mock_get.call_count, 1)

        # Revalidate on 304
        cache.delete(fresh_key)
        res3 = self.client.get("/github-stars/")
        self.assertEqual(res3["X-GitHub-Stars-Cache"], "REVALIDATED")
        self.assertEqual(res3.json()["stars"], 42)

        # Serve stale on network failure
        cache.delete(fresh_key)
        res4 = self.client.get("/github-stars/")
        self.assertEqual(res4.status_code, 200)
        self.assertEqual(res4["X-GitHub-Stars-Cache"], "STALE")
        self.assertEqual(res4.json()["stars"], 42)
