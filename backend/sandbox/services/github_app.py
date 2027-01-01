"""GitHub App (NeuronRunner Bot) authentication & installation token helpers.

When a GitHub App is configured (`GITHUB_APP_ID` + private key), automated PR
reviews and opt-in AI review comments are posted under the bot identity
(`<slug>[bot]`, e.g. `neuronrunner[bot]`) rather than a personal user account.
Human-submitted PR approvals/reviews continue to use the user's own GitHub token.
"""
from __future__ import annotations

import logging
import time
from pathlib import Path

import jwt
import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

_GITHUB_API_VERSION = "2022-11-28"
_INSTALLATION_ID_CACHE_TTL = 600  # 10 minutes
_INSTALLATION_MISSING_CACHE_TTL = 120  # 2 minutes (so fresh installs show up quickly)
_INSTALLATION_TOKEN_CACHE_TTL = 45 * 60  # 45 minutes (GitHub tokens expire after 60m)
_NOT_INSTALLED_SENTINEL = -1


def _load_private_key() -> str:
    raw = (getattr(settings, "GITHUB_APP_PRIVATE_KEY", "") or "").strip()
    if raw:
        # Handle env files storing PEM with literal "\n" escapes
        if "\\n" in raw and "\n" not in raw:
            raw = raw.replace("\\n", "\n")
        return raw

    key_path = (getattr(settings, "GITHUB_APP_PRIVATE_KEY_PATH", "") or "").strip()
    if key_path:
        try:
            return Path(key_path).read_text(encoding="utf-8").strip()
        except OSError:
            logger.warning("Could not read GITHUB_APP_PRIVATE_KEY_PATH at %s", key_path)
    return ""


def get_github_app_id() -> str:
    return (getattr(settings, "GITHUB_APP_ID", "") or "").strip()


def get_github_app_slug() -> str:
    return (getattr(settings, "GITHUB_APP_SLUG", "") or "neuronrunner").strip() or "neuronrunner"


def get_github_app_webhook_secret() -> str:
    return (getattr(settings, "GITHUB_APP_WEBHOOK_SECRET", "") or "").strip()


def is_github_app_configured() -> bool:
    return bool(get_github_app_id() and _load_private_key())


def get_github_app_bot_login() -> str:
    if not is_github_app_configured():
        return ""
    return f"{get_github_app_slug()}[bot]"


def get_github_app_install_url() -> str:
    if not is_github_app_configured():
        return ""
    return f"https://github.com/apps/{get_github_app_slug()}/installations/new"


def generate_github_app_jwt() -> str:
    """Generates a short-lived RS256 JWT identifying the GitHub App."""
    app_id = get_github_app_id()
    private_key = _load_private_key()
    if not app_id or not private_key:
        raise RuntimeError("GitHub App is not configured.")
    now = int(time.time())
    payload = {
        "iat": now - 60,  # 60s clock-skew allowance per GitHub docs
        "exp": now + 540,  # 9 minutes (GitHub max is 10m)
        "iss": str(app_id),
    }
    token = jwt.encode(payload, private_key, algorithm="RS256")
    return token.decode("utf-8") if isinstance(token, bytes) else str(token)


def _app_jwt_headers() -> dict[str, str]:
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {generate_github_app_jwt()}",
        "X-GitHub-Api-Version": _GITHUB_API_VERSION,
    }


def _repo_installation_cache_key(repo_full_name: str) -> str:
    return f"gh-app-inst-id:{repo_full_name.strip().lower()}"


def _installation_token_cache_key(installation_id: int) -> str:
    return f"gh-app-inst-token:{installation_id}"


def invalidate_repo_installation_cache(
    repo_full_name: str | None = None,
    installation_id: int | None = None,
) -> None:
    if repo_full_name:
        cache.delete(_repo_installation_cache_key(repo_full_name))
    if installation_id:
        cache.delete(_installation_token_cache_key(int(installation_id)))


def get_repo_installation_id(repo_full_name: str, *, use_cache: bool = True) -> int | None:
    """Returns the GitHub App installation ID for `owner/repo`, or None if not installed."""
    norm_repo = (repo_full_name or "").strip().lower()
    if not norm_repo or "/" not in norm_repo or not is_github_app_configured():
        return None

    cache_key = _repo_installation_cache_key(norm_repo)
    if use_cache:
        cached = cache.get(cache_key)
        if cached == _NOT_INSTALLED_SENTINEL:
            return None
        if isinstance(cached, int) and cached > 0:
            return cached

    try:
        res = requests.get(
            f"https://api.github.com/repos/{norm_repo}/installation",
            headers=_app_jwt_headers(),
            timeout=10,
            allow_redirects=False,
        )
        if res.status_code == 200:
            inst_id = (res.json() or {}).get("id")
            if inst_id:
                inst_int = int(inst_id)
                cache.set(cache_key, inst_int, timeout=_INSTALLATION_ID_CACHE_TTL)
                return inst_int
        elif res.status_code in (404, 403):
            cache.set(cache_key, _NOT_INSTALLED_SENTINEL, timeout=_INSTALLATION_MISSING_CACHE_TTL)
            return None
        else:
            logger.warning(
                "GitHub App installation lookup returned HTTP %s for %s",
                res.status_code,
                norm_repo,
            )
    except (requests.RequestException, ValueError, TypeError, RuntimeError):
        logger.warning("GitHub App installation lookup failed for %s", norm_repo, exc_info=True)
    return None


def get_installation_access_token(installation_id: int, *, use_cache: bool = True) -> str | None:
    """Exchanges the App JWT for a cached short-lived installation access token."""
    if not installation_id or not is_github_app_configured():
        return None

    cache_key = _installation_token_cache_key(installation_id)
    if use_cache:
        cached = cache.get(cache_key)
        if isinstance(cached, str) and cached:
            return cached

    try:
        res = requests.post(
            f"https://api.github.com/app/installations/{installation_id}/access_tokens",
            headers=_app_jwt_headers(),
            timeout=10,
            allow_redirects=False,
        )
        if res.status_code in (200, 201):
            token = str((res.json() or {}).get("token") or "").strip()
            if token:
                cache.set(cache_key, token, timeout=_INSTALLATION_TOKEN_CACHE_TTL)
                return token
        logger.warning(
            "GitHub App installation token exchange returned HTTP %s for installation %s",
            res.status_code,
            installation_id,
        )
    except (requests.RequestException, ValueError, TypeError, RuntimeError):
        logger.warning(
            "GitHub App installation token exchange failed for installation %s",
            installation_id,
            exc_info=True,
        )
    return None


def get_bot_headers_for_repo(
    repo_full_name: str,
    *,
    installation_id: int | None = None,
    use_cache: bool = True,
) -> tuple[dict[str, str] | None, int | None]:
    """Returns `(headers, installation_id)` for posting as `neuronrunner[bot]`, or `(None, None)`."""
    if not is_github_app_configured():
        return None, None
    resolved_id = installation_id or get_repo_installation_id(repo_full_name, use_cache=use_cache)
    if not resolved_id:
        return None, None
    token = get_installation_access_token(resolved_id, use_cache=use_cache)
    if not token:
        return None, resolved_id
    return (
        {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": _GITHUB_API_VERSION,
        },
        resolved_id,
    )


def get_bot_status_for_repo(repo_full_name: str, *, use_cache: bool = True) -> dict:
    """Returns serialized GitHub App bot availability/installation metadata for a repository."""
    configured = is_github_app_configured()
    if not configured:
        return {
            "bot_configured": False,
            "bot_installed": False,
            "bot_login": "",
            "bot_install_url": "",
            "posting_identity": "user",
        }
    inst_id = get_repo_installation_id(repo_full_name, use_cache=use_cache)
    installed = bool(inst_id)
    return {
        "bot_configured": True,
        "bot_installed": installed,
        "bot_login": get_github_app_bot_login(),
        "bot_install_url": get_github_app_install_url(),
        "posting_identity": "bot" if installed else "user",
    }


def verify_user_repo_access_for_bot(repo_full_name: str, user_headers: dict[str, str]) -> bool:
    """Ensures the calling user has authenticated GitHub access to `repo_full_name` before letting them post via the bot.

    Prevents confused-deputy abuse where an untrusted user asks the shared GitHub App
    to comment on a repository they cannot access.
    """
    if not user_headers or "Authorization" not in user_headers:
        return False
    norm_repo = (repo_full_name or "").strip().lower()
    if not norm_repo or "/" not in norm_repo:
        return False
    try:
        res = requests.get(
            f"https://api.github.com/repos/{norm_repo}",
            headers=user_headers,
            timeout=10,
            allow_redirects=False,
        )
        if res.status_code != 200:
            return False
        data = res.json() if isinstance(res.json(), dict) else {}
        perms = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
        # Require at least pull/triage/push/maintain/admin access on private repos, or valid repo visibility.
        if data.get("private"):
            return bool(perms.get("pull") or perms.get("push") or perms.get("admin") or perms.get("maintain"))
        return bool(perms.get("push") or perms.get("maintain") or perms.get("admin") or perms.get("triage"))
    except (requests.RequestException, ValueError, TypeError):
        return False
