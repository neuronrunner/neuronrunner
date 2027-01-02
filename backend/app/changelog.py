"""Cached public endpoints for GitHub Releases (/changelog/) and Stars (/github-stars/)."""

from __future__ import annotations

import logging
import os
import re
from typing import Any

import requests
from django.conf import settings
from django.core.cache import cache
from django.http import JsonResponse
from django.views.decorators.http import require_http_methods

logger = logging.getLogger(__name__)

DEFAULT_CHANGELOG_REPO = "neuronrunner/neuronrunner"
FRESH_TTL_SECONDS = 600
STARS_FRESH_TTL_SECONDS = 1800
STALE_TTL_SECONDS = 86400
ERROR_BACKOFF_TTL_SECONDS = 60
GITHUB_TIMEOUT_SECONDS = 6

_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_RELEASE_TAG_RE = re.compile(r"^(desktop-)?v\d+\.\d+\.\d+$")
_INSTALLER_ASSET_RE = re.compile(r"\.(dmg|pkg|exe|deb|AppImage|zip)$", re.IGNORECASE)


def _changelog_repo() -> str:
    raw = (
        getattr(settings, "CHANGELOG_GITHUB_REPO", None)
        or os.getenv("CHANGELOG_GITHUB_REPO", "")
        or DEFAULT_CHANGELOG_REPO
    ).strip()
    return raw if _REPO_RE.match(raw) else DEFAULT_CHANGELOG_REPO


def _cache_keys(repo: str) -> tuple[str, str, str]:
    return (
        f"changelog:releases:fresh:v2:{repo}",
        f"changelog:releases:stale:v2:{repo}",
        f"changelog:releases:etag:v2:{repo}",
    )


def _stars_cache_keys(repo: str) -> tuple[str, str, str]:
    return (
        f"github:stars:fresh:v1:{repo}",
        f"github:stars:stale:v1:{repo}",
        f"github:stars:etag:v1:{repo}",
    )


def _safe_cache_get(key: str) -> Any:
    try:
        return cache.get(key)
    except Exception:
        logger.debug("Changelog cache get failed for %s", key, exc_info=True)
        return None


def _safe_cache_set(key: str, value: Any, timeout: int) -> None:
    try:
        cache.set(key, value, timeout=timeout)
    except Exception:
        logger.debug("Changelog cache set failed for %s", key, exc_info=True)


def _normalize_assets(raw_assets: Any) -> list[dict[str, str]]:
    if not isinstance(raw_assets, list):
        return []
    out: list[dict[str, str]] = []
    for asset in raw_assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "").strip()
        url = str(asset.get("browser_download_url") or "").strip()
        if name and url and _INSTALLER_ASSET_RE.search(name):
            out.append({"name": name, "browser_download_url": url})
    return out


def normalize_github_releases(raw_releases: Any, repo: str) -> list[dict[str, Any]]:
    if not isinstance(raw_releases, list):
        return []
    normalized: list[dict[str, Any]] = []
    seen_tags: set[str] = set()
    for item in raw_releases:
        if not isinstance(item, dict):
            continue
        if item.get("draft") or item.get("prerelease"):
            continue
        tag = str(item.get("tag_name") or "").strip()
        published_at = str(item.get("published_at") or "").strip()
        if not _RELEASE_TAG_RE.match(tag) or not published_at or tag in seen_tags:
            continue
        seen_tags.add(tag)
        name = str(item.get("name") or "").strip() or tag
        html_url = str(item.get("html_url") or "").strip() or f"https://github.com/{repo}/releases/tag/{tag}"
        body = str(item.get("body") or "")
        entry: dict[str, Any] = {
            "tag": tag,
            "name": name,
            "published_at": published_at,
            "html_url": html_url,
            "body": body,
        }
        assets = _normalize_assets(item.get("assets"))
        if assets:
            entry["assets"] = assets
        normalized.append(entry)
    normalized.sort(key=lambda entry: entry["published_at"], reverse=True)
    return normalized


def _build_headers(etag: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NeuronRunner-Changelog",
    }
    token = (getattr(settings, "GITHUB_TOKEN", None) or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if etag:
        headers["If-None-Match"] = etag
    return headers


def get_cached_changelog_releases() -> tuple[dict[str, Any] | None, str]:
    """Return (payload, cache_status). Uses ETag revalidation and stale fallback."""
    repo = _changelog_repo()
    fresh_key, stale_key, etag_key = _cache_keys(repo)

    fresh = _safe_cache_get(fresh_key)
    if isinstance(fresh, dict) and isinstance(fresh.get("releases"), list):
        return fresh, "HIT"

    stale = _safe_cache_get(stale_key)
    etag = _safe_cache_get(etag_key) if isinstance(stale, dict) else None

    url = f"https://api.github.com/repos/{repo}/releases"
    try:
        response = requests.get(
            url,
            params={"per_page": 50},
            headers=_build_headers(etag if isinstance(etag, str) else None),
            timeout=GITHUB_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        logger.warning("Failed to fetch GitHub releases for %s: %s", repo, exc)
        if isinstance(stale, dict):
            _safe_cache_set(fresh_key, stale, ERROR_BACKOFF_TTL_SECONDS)
            return stale, "STALE"
        return None, "ERROR"

    if response.status_code == 304 and isinstance(stale, dict):
        _safe_cache_set(fresh_key, stale, FRESH_TTL_SECONDS)
        _safe_cache_set(stale_key, stale, STALE_TTL_SECONDS)
        if isinstance(etag, str):
            _safe_cache_set(etag_key, etag, STALE_TTL_SECONDS)
        return stale, "REVALIDATED"

    if response.status_code == 200:
        try:
            raw = response.json()
        except ValueError:
            raw = None
        if isinstance(raw, list):
            payload = {
                "repo": repo,
                "source": "github",
                "releases": normalize_github_releases(raw, repo),
            }
            _safe_cache_set(fresh_key, payload, FRESH_TTL_SECONDS)
            _safe_cache_set(stale_key, payload, STALE_TTL_SECONDS)
            resp_etag = (response.headers.get("ETag") or "").strip()
            if resp_etag:
                _safe_cache_set(etag_key, resp_etag, STALE_TTL_SECONDS)
            return payload, "MISS"

    logger.warning(
        "GitHub releases API returned unexpected status %s for %s",
        response.status_code,
        repo,
    )
    if isinstance(stale, dict):
        _safe_cache_set(fresh_key, stale, ERROR_BACKOFF_TTL_SECONDS)
        return stale, "STALE"
    return None, "ERROR"


def get_cached_github_stars() -> tuple[dict[str, Any] | None, str]:
    """Return ({repo, stars}, cache_status) using ETag revalidation and stale fallback."""
    repo = _changelog_repo()
    fresh_key, stale_key, etag_key = _stars_cache_keys(repo)

    fresh = _safe_cache_get(fresh_key)
    if isinstance(fresh, dict) and isinstance(fresh.get("stars"), int):
        return fresh, "HIT"

    stale = _safe_cache_get(stale_key)
    etag = _safe_cache_get(etag_key) if isinstance(stale, dict) else None

    url = f"https://api.github.com/repos/{repo}"
    try:
        response = requests.get(
            url,
            headers=_build_headers(etag if isinstance(etag, str) else None),
            timeout=GITHUB_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        logger.warning("Failed to fetch GitHub stars for %s: %s", repo, exc)
        if isinstance(stale, dict):
            _safe_cache_set(fresh_key, stale, ERROR_BACKOFF_TTL_SECONDS)
            return stale, "STALE"
        return None, "ERROR"

    if response.status_code == 304 and isinstance(stale, dict):
        _safe_cache_set(fresh_key, stale, STARS_FRESH_TTL_SECONDS)
        _safe_cache_set(stale_key, stale, STALE_TTL_SECONDS)
        if isinstance(etag, str):
            _safe_cache_set(etag_key, etag, STALE_TTL_SECONDS)
        return stale, "REVALIDATED"

    if response.status_code == 200:
        try:
            raw = response.json()
        except ValueError:
            raw = None
        if isinstance(raw, dict) and isinstance(raw.get("stargazers_count"), int):
            payload = {
                "repo": repo,
                "stars": raw["stargazers_count"],
            }
            _safe_cache_set(fresh_key, payload, STARS_FRESH_TTL_SECONDS)
            _safe_cache_set(stale_key, payload, STALE_TTL_SECONDS)
            resp_etag = (response.headers.get("ETag") or "").strip()
            if resp_etag:
                _safe_cache_set(etag_key, resp_etag, STALE_TTL_SECONDS)
            return payload, "MISS"

    logger.warning(
        "GitHub repo API returned unexpected status %s for %s",
        response.status_code,
        repo,
    )
    if isinstance(stale, dict):
        _safe_cache_set(fresh_key, stale, ERROR_BACKOFF_TTL_SECONDS)
        return stale, "STALE"
    return None, "ERROR"


@require_http_methods(["GET", "HEAD"])
def changelog_releases_view(request):
    payload, cache_status = get_cached_changelog_releases()
    if payload is None:
        resp = JsonResponse(
            {"error": "Unable to fetch releases from GitHub", "releases": []},
            status=502,
        )
        resp["Cache-Control"] = "no-store"
        resp["X-Changelog-Cache"] = cache_status
        return resp

    resp = JsonResponse(payload)
    resp["Cache-Control"] = "public, max-age=300, stale-while-revalidate=600"
    resp["X-Changelog-Cache"] = cache_status
    return resp


@require_http_methods(["GET", "HEAD"])
def github_stars_view(request):
    payload, cache_status = get_cached_github_stars()
    if payload is None:
        resp = JsonResponse({"error": "Unable to fetch GitHub star count", "stars": None}, status=502)
        resp["Cache-Control"] = "no-store"
        resp["X-GitHub-Stars-Cache"] = cache_status
        return resp

    resp = JsonResponse(payload)
    resp["Cache-Control"] = "public, max-age=900, stale-while-revalidate=1800"
    resp["X-GitHub-Stars-Cache"] = cache_status
    return resp
