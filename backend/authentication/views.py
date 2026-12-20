import base64
import hashlib
import hmac
import logging
import os
import re
import secrets
from datetime import timedelta
from urllib.parse import urlencode, urlsplit

from sandbox.services.sandbox_service import SandboxBootstrapService
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core import signing
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.core.validators import validate_email
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import RefreshToken
from social_core.exceptions import AuthForbidden, AuthTokenError, MissingBackend
from social_django.utils import load_backend, load_strategy
from user.serializers import UserSerializer
from utils.cache import delete_cache, get_cache, set_cache

from .models import OTP
from .serializers import LoginSerializer, SocialAuthSerializer
from .services.email_hygiene import validate_registration_email
from .services.turnstile import get_client_ip, verify_turnstile_token

User = get_user_model()

logger = logging.getLogger(__name__)
PASSWORD_RESET_TOKEN_SALT = 'password_reset'
PASSWORD_RESET_TOKEN_MAX_AGE_SECONDS = 15 * 60
RESET_TOKEN_CACHE_PREFIX = 'used_reset_token:'
OTP_ATTEMPT_CACHE_PREFIX = 'otp_attempts:'
MAX_OTP_ATTEMPTS = 5
OTP_ATTEMPT_TIMEOUT = 300  # 5 minutes
GITHUB_OAUTH_SESSION_COOKIE = 'nr_github_oauth_session'
GOOGLE_OAUTH_SESSION_COOKIE = 'nr_google_oauth_session'
GITHUB_OAUTH_STATE_MAX_AGE = 600


def _record_user_auth_metadata(user, *, method=None, request=None, is_new=False):
    """Update last_login and capture signup attribution on first creation."""
    update_fields = ['last_login']
    user.last_login = timezone.now()
    if is_new:
        if method and not user.signup_method:
            user.signup_method = str(method)[:24]
            update_fields.append('signup_method')
        elif method:
            user.signup_method = str(method)[:24]
            update_fields.append('signup_method')
        data = getattr(request, 'data', {}) if request is not None else {}
        if isinstance(data, dict):
            src = (data.get('utm_source') or data.get('signup_source') or data.get('referrer') or '').strip()
            med = (data.get('utm_medium') or '').strip()
            camp = (data.get('utm_campaign') or '').strip()
            if src:
                user.signup_source = src[:120]
                update_fields.append('signup_source')
            if med:
                user.utm_medium = med[:120]
                update_fields.append('utm_medium')
            if camp:
                user.utm_campaign = camp[:120]
                update_fields.append('utm_campaign')
    user.save(update_fields=update_fields)


def build_auth_payload(user):
    refresh = RefreshToken.for_user(user)
    access = str(refresh.access_token)
    return {
        'token': access,
        'access': access,
        'refresh': str(refresh),
        'user': UserSerializer(user).data,
    }


def build_password_reset_token(email):
    return signing.dumps({'email': email, 'purpose': 'password_reset'}, salt=PASSWORD_RESET_TOKEN_SALT)


def parse_password_reset_token(reset_token):
    try:
        payload = signing.loads(
            reset_token,
            salt=PASSWORD_RESET_TOKEN_SALT,
            max_age=PASSWORD_RESET_TOKEN_MAX_AGE_SECONDS,
        )
    except signing.BadSignature:
        return None

    if payload.get('purpose') != 'password_reset':
        return None

    return payload


def is_token_used(reset_token):
    """Check if reset token has already been used"""
    cache_key = f"{RESET_TOKEN_CACHE_PREFIX}{reset_token}"
    return get_cache(cache_key) is not None


def mark_token_used(reset_token):
    """Mark reset token as used to prevent replay attacks"""
    cache_key = f"{RESET_TOKEN_CACHE_PREFIX}{reset_token}"
    set_cache(cache_key, True, timeout=PASSWORD_RESET_TOKEN_MAX_AGE_SECONDS)


def check_rate_limit(key_prefix, identifier, max_attempts, timeout):
    """Generic rate limiting check"""
    cache_key = f"{key_prefix}{identifier}"
    attempts = get_cache(cache_key)
    attempts = int(attempts) if attempts is not None else 0

    if attempts >= max_attempts:
        return False, "Too many attempts. Please try again later."

    set_cache(cache_key, attempts + 1, timeout=timeout)
    return True, None


SIGNUP_IP_CACHE_PREFIX = 'signup_ip:'


def _check_signup_ip_limit(request) -> tuple[bool, str | None]:
    max_signups = int(getattr(settings, 'MAX_SIGNUPS_PER_IP_PER_DAY', 3) or 0)
    if max_signups <= 0:
        return True, None
    ip = get_client_ip(request)
    if not ip:
        return True, None
    count = get_cache(f"{SIGNUP_IP_CACHE_PREFIX}{ip}")
    count = int(count) if count is not None else 0
    if count >= max_signups:
        return False, "Too many accounts created from this IP address. Please try again later."
    return True, None


def _record_signup_ip(request) -> None:
    max_signups = int(getattr(settings, 'MAX_SIGNUPS_PER_IP_PER_DAY', 3) or 0)
    if max_signups <= 0:
        return
    ip = get_client_ip(request)
    if not ip:
        return
    window = int(getattr(settings, 'SIGNUP_IP_WINDOW_SECONDS', 86400) or 86400)
    cache_key = f"{SIGNUP_IP_CACHE_PREFIX}{ip}"
    count = get_cache(cache_key)
    count = int(count) if count is not None else 0
    set_cache(cache_key, count + 1, timeout=window)


class SendOTPView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'send_otp'

    def post(self, request):
        turnstile_token = request.data.get('cf_turnstile_response') or request.data.get('turnstile_token')
        ok, err_msg = verify_turnstile_token(request, turnstile_token, expected_action='send_otp')
        if not ok:
            return Response({"error": err_msg}, status=status.HTTP_403_FORBIDDEN)

        ip_ok, ip_err = _check_signup_ip_limit(request)
        if not ip_ok:
            return Response({"error": ip_err}, status=status.HTTP_429_TOO_MANY_REQUESTS)

        email = request.data.get('email')
        if not email:
            return Response({"error": "Email required"}, status=status.HTTP_400_BAD_REQUEST)

        try:
            validate_email(email)
        except ValidationError:
            return Response({"error": "Invalid email"}, status=status.HTTP_400_BAD_REQUEST)

        hygiene_error = validate_registration_email(email)
        if hygiene_error:
            return Response({"error": hygiene_error}, status=status.HTTP_400_BAD_REQUEST)

        # Delete existing OTPs and create new one
        OTP.objects.filter(email=email).delete()
        otp = ''.join(secrets.choice('0123456789') for _ in range(6))
        OTP.objects.create(email=email, otp=otp)

        # Synchronous email sending
        try:
            send_mail(
                subject='Your OTP Code',
                message=f'Your verification code is: {otp}',
                from_email=settings.DEFAULT_FROM_EMAIL,
                recipient_list=[email],
                fail_silently=True
            )
        except Exception as e:
            logger.error(f"Failed to send OTP email to {email}: {str(e)}")
            return Response({"error": "Failed to send OTP"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response({"detail": "OTP sent successfully"}, status=status.HTTP_200_OK)


class SendPasswordResetOTPView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'send_otp'

    def post(self, request):
        turnstile_token = request.data.get('cf_turnstile_response') or request.data.get('turnstile_token')
        ok, err_msg = verify_turnstile_token(request, turnstile_token, expected_action='password_reset')
        if not ok:
            return Response({"error": err_msg}, status=status.HTTP_403_FORBIDDEN)

        email = request.data.get('email')
        if not email:
            return Response({"error": "Email required"}, status=status.HTTP_400_BAD_REQUEST)

        try:
            validate_email(email)
        except ValidationError:
            return Response({"error": "Invalid email"}, status=status.HTTP_400_BAD_REQUEST)

        user_exists = User.objects.filter(email=email).exists()

        if user_exists:
            OTP.objects.filter(email=email).delete()
            otp = ''.join(secrets.choice('0123456789') for _ in range(6))
            OTP.objects.create(email=email, otp=otp)

            try:
                send_mail(
                    subject='Your Password Reset Code',
                    message=f'Your password reset code is: {otp}',
                    from_email=settings.DEFAULT_FROM_EMAIL,
                    recipient_list=[email],
                    fail_silently=True
                )
            except Exception as e:
                logger.error(f"Failed to send password reset OTP email to {email}: {str(e)}")

        return Response(
            {"detail": "If an account exists with this email, a password reset code has been sent."},
            status=status.HTTP_200_OK
        )


class ValidatePasswordResetOTPView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'validate_otp'

    def post(self, request):
        email = request.data.get('email')
        otp = request.data.get('otp')

        if not email or not otp:
            return Response({"error": "Email and OTP are required"}, status=status.HTTP_400_BAD_REQUEST)

        # Rate limiting check
        allowed, error_msg = check_rate_limit(
            OTP_ATTEMPT_CACHE_PREFIX,
            email,
            MAX_OTP_ATTEMPTS,
            OTP_ATTEMPT_TIMEOUT
        )
        if not allowed:
            return Response({"error": error_msg}, status=status.HTTP_429_TOO_MANY_REQUESTS)

        try:
            User.objects.get(email=email)
        except User.DoesNotExist:
            # Return generic error to prevent user enumeration
            return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

        try:
            otp_record = OTP.objects.get(
                email=email,
                otp=otp,
                created_at__gte=timezone.now() - timedelta(minutes=30)
            )
        except OTP.DoesNotExist:
            return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

        reset_token = build_password_reset_token(email)
        otp_record.delete()

        # Clear rate limiting on success
        delete_cache(f"{OTP_ATTEMPT_CACHE_PREFIX}{email}")

        return Response({"reset_token": reset_token}, status=status.HTTP_200_OK)


class ResetPasswordView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'reset_password'

    def post(self, request):
        reset_token = request.data.get('reset_token')
        new_password = request.data.get('new_password')

        if not reset_token or not new_password:
            return Response({"error": "Reset token and new password are required"}, status=status.HTTP_400_BAD_REQUEST)

        token_payload = parse_password_reset_token(reset_token)
        if token_payload is None:
            return Response({"error": "Invalid or expired reset token"}, status=status.HTTP_400_BAD_REQUEST)

        email = token_payload.get('email')
        if not email:
            return Response({"error": "Invalid reset token"}, status=status.HTTP_400_BAD_REQUEST)

        if is_token_used(reset_token):
            return Response({"error": "Reset token has already been used"}, status=status.HTTP_400_BAD_REQUEST)

        try:
            user = User.objects.get(email=email)
        except User.DoesNotExist:
            return Response({"error": "Invalid reset token"}, status=status.HTTP_400_BAD_REQUEST)

        try:
            validate_password(new_password, user=user)
        except ValidationError as exc:
            return Response({"error": exc.messages[0]}, status=status.HTTP_400_BAD_REQUEST)

        user.set_password(new_password)
        user.save(update_fields=['password'])

        mark_token_used(reset_token)

        return Response({"detail": "Password reset successfully"}, status=status.HTTP_200_OK)


class UsernameCheckView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'check_username'

    def get(self, request):
        username = request.query_params.get('username', '')
        if not re.match(settings.USERNAME_REGEX, username):
            return Response({"valid": False, "error": "Invalid username format."})

        if username.lower() in settings.RESERVED_USERNAMES:
            return Response({"valid": False, "error": "This username is reserved."})

        if User.objects.filter(username=username).exists():
            return Response({"valid": False, "error": "Username already taken."})

        return Response({"valid": True})


class RegisterView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'register'

    def post(self, request):
        turnstile_token = request.data.get('cf_turnstile_response') or request.data.get('turnstile_token')
        ok, err_msg = verify_turnstile_token(request, turnstile_token, expected_action='signup')
        if not ok:
            return Response({"error": err_msg}, status=status.HTTP_403_FORBIDDEN)

        ip_ok, ip_err = _check_signup_ip_limit(request)
        if not ip_ok:
            return Response({"error": ip_err}, status=status.HTTP_429_TOO_MANY_REQUESTS)

        serializer = UserSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        hygiene_error = validate_registration_email(data['email'])
        if hygiene_error:
            return Response({"error": hygiene_error}, status=status.HTTP_400_BAD_REQUEST)

        allowed, error_msg = check_rate_limit(
            OTP_ATTEMPT_CACHE_PREFIX,
            data['email'],
            MAX_OTP_ATTEMPTS,
            OTP_ATTEMPT_TIMEOUT
        )
        if not allowed:
            return Response({"error": error_msg}, status=status.HTTP_429_TOO_MANY_REQUESTS)

        try:
            otp_record = OTP.objects.get(
                email=data['email'],
                otp=data['otp'],
                created_at__gte=timezone.now() - timedelta(minutes=30)
            )
        except OTP.DoesNotExist:
            return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

        # Check for existing users
        if User.objects.filter(username=data['username']).exists():
            return Response({"error": "Username already exists"}, status=status.HTTP_400_BAD_REQUEST)

        # Validate password strength before creating user
        candidate_user = User(
            username=data['username'],
            email=data['email'],
            first_name=data.get('first_name', ''),
            last_name=data.get('last_name', ''),
        )
        try:
            validate_password(data['password'], user=candidate_user)
        except ValidationError as exc:
            return Response({"error": exc.messages[0]}, status=status.HTTP_400_BAD_REQUEST)

        # Create user
        user = serializer.save()
        _record_signup_ip(request)
        _record_user_auth_metadata(user, method='email', request=request, is_new=True)
        SandboxBootstrapService.ensure_personal_workspace(user)
        otp_record.delete()

        delete_cache(f"{OTP_ATTEMPT_CACHE_PREFIX}{data['email']}")

        return Response(build_auth_payload(user), status=status.HTTP_201_CREATED)


class LoginView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'login'

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        user = serializer.validated_data['user']
        _record_user_auth_metadata(user)
        return Response(build_auth_payload(user), status=status.HTTP_200_OK)


class LogoutView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        refresh_token = request.data.get('refresh')
        if not refresh_token:
            return Response({"detail": "Successfully logged out"}, status=status.HTTP_200_OK)

        try:
            token = RefreshToken(refresh_token)
            token_user_id = token.get('user_id')
            if token_user_id is not None and str(token_user_id) != str(request.user.uuid):
                return Response(
                    {"error": "Refresh token does not belong to the authenticated user"},
                    status=status.HTTP_403_FORBIDDEN,
                )
            token.blacklist()
        except TokenError:
            # Token is already expired, malformed, or blacklisted.
            return Response({"detail": "Successfully logged out"}, status=status.HTTP_200_OK)

        return Response({"detail": "Successfully logged out"}, status=status.HTTP_200_OK)


class VerifyTokenView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        """Verify if the current token is valid and return user data"""
        return Response({
            'valid': True,
            'user': UserSerializer(request.user).data
        }, status=status.HTTP_200_OK)


class SocialLoginView(APIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'login'
    serializer_class = SocialAuthSerializer

    def post(self, request):
        serializer = self.serializer_class(data=request.data)
        serializer.is_valid(raise_exception=True)

        provider = serializer.validated_data['provider']
        access_token = serializer.validated_data['access_token']

        try:
            # Load backend
            backend = load_backend(
                load_strategy(request),
                provider,
                redirect_uri=None
            )
        except MissingBackend:
            return Response(
                {'error': 'Invalid provider'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            # Authenticate user
            existing_emails = set(User.objects.filter(social_auth__provider=provider).values_list('pk', flat=True))
            user = backend.do_auth(access_token)
            is_new = bool(user and user.pk not in existing_emails and (timezone.now() - user.date_joined) < timedelta(seconds=60))
        except (AuthTokenError, AuthForbidden) as e:
            logger.warning(f"Social auth failed for provider {provider}: {str(e)}")
            return Response(
                {'error': 'Authentication failed'},
                status=status.HTTP_400_BAD_REQUEST
            )
        except Exception as e:
            logger.error(f"Unexpected error in social auth: {str(e)}")
            return Response(
                {'error': 'Authentication failed'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if user and user.is_active:
            method_name = 'google' if 'google' in str(provider).lower() else str(provider)
            _record_user_auth_metadata(user, method=method_name, request=request, is_new=is_new)
            SandboxBootstrapService.ensure_personal_workspace(user)
            return Response(build_auth_payload(user), status=status.HTTP_200_OK)

        return Response(
            {'error': 'Authentication failed'},
            status=status.HTTP_400_BAD_REQUEST
        )


def _is_allowed_frontend_origin(origin):
    if not origin:
        return False
    allowed_origins = set(getattr(settings, 'CORS_ALLOWED_ORIGINS', [])) | {settings.FRONTEND_BASE_URL}
    if origin in allowed_origins:
        return True
    for pattern in getattr(settings, 'CORS_ALLOWED_ORIGIN_REGEXES', []):
        if re.match(pattern, origin):
            return True
    return False


def _valid_oauth_nonce(nonce):
    return isinstance(nonce, str) and 16 <= len(nonce) <= 128 and bool(re.fullmatch(r'[A-Za-z0-9_-]+', nonce))


def _valid_code_challenge(challenge):
    return isinstance(challenge, str) and 43 <= len(challenge) <= 128 and bool(re.fullmatch(r'[A-Za-z0-9_-]+', challenge))


def _valid_code_verifier(verifier):
    return isinstance(verifier, str) and 43 <= len(verifier) <= 128 and bool(re.fullmatch(r'[A-Za-z0-9._~-]+', verifier))


def _is_allowed_desktop_redirect(raw_url):
    if not isinstance(raw_url, str) or not raw_url:
        return False
    if raw_url == 'neuronrunner://auth/callback':
        return True
    try:
        parsed = urlsplit(raw_url)
    except ValueError:
        return False
    return (
        parsed.scheme == 'http'
        and parsed.hostname == '127.0.0.1'
        and parsed.port is not None
        and 1024 <= parsed.port <= 65535
        and parsed.path == '/oauth/callback'
        and not parsed.query
        and not parsed.fragment
        and not parsed.username
        and not parsed.password
    )


def _render_desktop_oauth_redirect(desktop_redirect, payload, nonce, code_challenge, cache_prefix, cookie_name=None):
    from django.shortcuts import redirect

    if payload.get('error'):
        query = urlencode({'error': str(payload['error']), 'state': nonce})
    else:
        exchange_code = secrets.token_urlsafe(32)
        set_cache(
            f"{cache_prefix}:{exchange_code}",
            {
                'payload': payload,
                'code_challenge': code_challenge,
                'nonce': nonce,
            },
            timeout=120,
        )
        query = urlencode({'code': exchange_code, 'state': nonce})

    response = redirect(f"{desktop_redirect}?{query}")
    response["Cross-Origin-Opener-Policy"] = "unsafe-none"
    if cookie_name:
        response.delete_cookie(cookie_name, samesite="Lax")
    return response


def _redeem_desktop_oauth_exchange(request, cache_prefix):
    data = request.data if isinstance(request.data, dict) else {}
    code = (data.get('code') or '').strip()
    code_verifier = (data.get('code_verifier') or '').strip()
    nonce = (data.get('nonce') or '').strip()

    if not _valid_oauth_nonce(code) or not _valid_oauth_nonce(nonce) or not _valid_code_verifier(code_verifier):
        return Response({'error': 'Invalid OAuth exchange parameters'}, status=status.HTTP_400_BAD_REQUEST)

    cache_key = f"{cache_prefix}:{code}"
    cached = get_cache(cache_key)
    delete_cache(cache_key)
    if not isinstance(cached, dict):
        return Response({'error': 'Invalid or expired OAuth code'}, status=status.HTTP_400_BAD_REQUEST)

    expected_nonce = str(cached.get('nonce') or '')
    expected_challenge = str(cached.get('code_challenge') or '')
    if not expected_nonce or not expected_challenge or not hmac.compare_digest(expected_nonce, nonce):
        return Response({'error': 'OAuth state mismatch'}, status=status.HTTP_403_FORBIDDEN)

    computed_challenge = base64.urlsafe_b64encode(
        hashlib.sha256(code_verifier.encode('ascii')).digest()
    ).rstrip(b'=').decode('ascii')
    if not hmac.compare_digest(computed_challenge, expected_challenge):
        return Response({'error': 'Invalid PKCE code verifier'}, status=status.HTTP_403_FORBIDDEN)

    return Response(cached['payload'], status=status.HTTP_200_OK)


class GithubOAuthStartView(APIView):
    """Initiate GitHub OAuth authentication flow."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_start'

    def get(self, request):
        from django.conf import settings as dj_settings
        from django.shortcuts import redirect
        from django.urls import reverse

        client_id = dj_settings.SOCIAL_AUTH_GITHUB_KEY
        if not client_id:
            return Response({"error": "GitHub OAuth client ID not configured"}, status=500)

        req_origin = (request.GET.get('origin') or '').strip()
        target_origin = req_origin if _is_allowed_frontend_origin(req_origin) else dj_settings.FRONTEND_BASE_URL
        token = request.GET.get('token') or ''
        oauth_session = secrets.token_urlsafe(32)
        nonce = (request.GET.get('nonce') or '').strip()
        if not _valid_oauth_nonce(nonce):
            nonce = secrets.token_urlsafe(24)

        desktop_mode = (request.GET.get('desktop') or '').strip().lower() in ('1', 'true', 'yes')
        desktop_redirect = (request.GET.get('desktop_redirect') or '').strip()
        code_challenge = (request.GET.get('code_challenge') or '').strip()
        code_challenge_method = (request.GET.get('code_challenge_method') or '').strip()

        state_payload = {
            'origin': target_origin,
            'token': token,
            'session': oauth_session,
            'nonce': nonce,
        }
        if (
            desktop_mode
            and _is_allowed_desktop_redirect(desktop_redirect)
            and _valid_code_challenge(code_challenge)
            and code_challenge_method == 'S256'
        ):
            state_payload['desktop_redirect'] = desktop_redirect
            state_payload['code_challenge'] = code_challenge

        state = 'ghlogin:' + signing.dumps(state_payload, salt='github_oauth_login')

        redirect_uri = getattr(dj_settings, 'GITHUB_REDIRECT_URI', None) or os.getenv('GITHUB_REDIRECT_URI', '').strip() or request.build_absolute_uri(reverse('github_oauth_callback'))

        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "scope": "repo,user",
            "state": state,
        }

        auth_url = f"https://github.com/login/oauth/authorize?{urlencode(params)}"
        response = redirect(auth_url)
        response["Cross-Origin-Opener-Policy"] = "unsafe-none"
        response.set_cookie(
            GITHUB_OAUTH_SESSION_COOKIE,
            oauth_session,
            max_age=GITHUB_OAUTH_STATE_MAX_AGE,
            httponly=True,
            secure=not dj_settings.DEBUG or request.is_secure(),
            samesite="Lax",
        )
        return response


class GithubOAuthResultView(APIView):
    """One-time retrieval of GitHub OAuth login result (web popup fallback via GET, desktop PKCE exchange via POST)."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_callback'

    def get(self, request):
        nonce = (request.GET.get('nonce') or '').strip()
        if not _valid_oauth_nonce(nonce):
            return Response({'error': 'Invalid nonce'}, status=status.HTTP_400_BAD_REQUEST)

        cookie_session = (request.COOKIES.get(GITHUB_OAUTH_SESSION_COOKIE) or '').strip()
        if not cookie_session:
            return Response({'error': 'Missing OAuth session'}, status=status.HTTP_403_FORBIDDEN)

        cache_key = f"github-oauth-result:{nonce}"
        cached = get_cache(cache_key)
        if not cached:
            return Response({'status': 'pending'}, status=status.HTTP_404_NOT_FOUND)

        if not isinstance(cached, dict) or not cached.get('session') or not hmac.compare_digest(cookie_session, str(cached['session'])):
            return Response({'error': 'Invalid OAuth session'}, status=status.HTTP_403_FORBIDDEN)

        delete_cache(cache_key)
        response = Response(cached['payload'], status=status.HTTP_200_OK)
        response.delete_cookie(GITHUB_OAUTH_SESSION_COOKIE, samesite="Lax")
        return response

    def post(self, request):
        return _redeem_desktop_oauth_exchange(request, 'github-oauth-desktop')


class GithubOAuthCallbackView(APIView):
    """Complete GitHub OAuth authentication flow and notify parent window or desktop loopback."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_callback'

    def _render_popup_response(
        self,
        request,
        payload,
        status_code=200,
        target_origin=None,
        nonce=None,
        oauth_session=None,
        desktop_redirect=None,
        code_challenge=None,
    ):
        import json
        from django.http import HttpResponse

        payload_with_source = {**payload, "source": "github-oauth"}
        if (
            _is_allowed_desktop_redirect(desktop_redirect)
            and _valid_code_challenge(code_challenge)
            and _valid_oauth_nonce(nonce)
        ):
            return _render_desktop_oauth_redirect(
                desktop_redirect,
                payload_with_source,
                nonce,
                code_challenge,
                'github-oauth-desktop',
                cookie_name=GITHUB_OAUTH_SESSION_COOKIE,
            )

        req_origin = target_origin or request.headers.get("Origin") or request.GET.get("origin")
        resolved_origin = req_origin if _is_allowed_frontend_origin(req_origin) else settings.FRONTEND_BASE_URL
        target_origin_json = json.dumps(resolved_origin)

        if _valid_oauth_nonce(nonce) and oauth_session:
            set_cache(
                f"github-oauth-result:{nonce}",
                {"session": oauth_session, "payload": payload_with_source},
                timeout=120,
            )
        payload_str = json.dumps(payload_with_source).replace("<", "\\u003c")
        status_message = "Authentication failed. Closing..." if payload.get("error") else "Authentication complete. Redirecting..."

        html_content = f"""
        <!DOCTYPE html>
        <html>
        <head>
            <title>Authentication Redirect</title>
        </head>
        <body>
            <p>{status_message}</p>
            <script>
                try {{
                    const payload = {payload_str};
                    if (window.opener) {{
                        window.opener.postMessage(payload, {target_origin_json});
                    }}
                }} catch (e) {{
                    console.error("Failed to postMessage:", e);
                }}
                setTimeout(function() {{
                    window.close();
                }}, 150);
            </script>
        </body>
        </html>
        """
        response = HttpResponse(html_content, status=status_code)
        response["Cross-Origin-Opener-Policy"] = "unsafe-none"
        return response

    def get(self, request):
        import requests
        from django.conf import settings as dj_settings
        from django.urls import reverse

        from .github_connection import PREFIX, complete_github_connection
        if request.GET.get('state', '').startswith(PREFIX):
            return complete_github_connection(request)

        state = request.GET.get('state') or ''
        if not state.startswith('ghlogin:'):
            return self._render_popup_response(request, {"error": "Invalid or expired OAuth state"}, status_code=400)

        try:
            state_payload = signing.loads(
                state[len('ghlogin:'):],
                salt='github_oauth_login',
                max_age=GITHUB_OAUTH_STATE_MAX_AGE,
            )
            if not isinstance(state_payload, dict):
                raise signing.BadSignature("Invalid state payload")
        except signing.BadSignature:
            return self._render_popup_response(request, {"error": "Invalid or expired OAuth state"}, status_code=400)

        target_origin = state_payload.get('origin')
        nonce = state_payload.get('nonce')
        desktop_redirect = state_payload.get('desktop_redirect')
        code_challenge = state_payload.get('code_challenge')
        state_session = (state_payload.get('session') or '').strip()
        cookie_session = (request.COOKIES.get(GITHUB_OAUTH_SESSION_COOKIE) or '').strip()
        if not cookie_session or not state_session or not hmac.compare_digest(cookie_session, state_session):
            return self._render_popup_response(
                request,
                {"error": "Invalid or expired OAuth session"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        oauth_error = request.GET.get('error_description') or request.GET.get('error')
        if oauth_error:
            return self._render_popup_response(
                request,
                {"error": oauth_error},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                oauth_session=state_session,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        code = request.GET.get('code')
        if not code:
            return self._render_popup_response(
                request,
                {"error": "No code provided"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                oauth_session=state_session,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        client_id = dj_settings.SOCIAL_AUTH_GITHUB_KEY
        client_secret = dj_settings.SOCIAL_AUTH_GITHUB_SECRET
        redirect_uri = getattr(dj_settings, 'GITHUB_REDIRECT_URI', None) or os.getenv('GITHUB_REDIRECT_URI', '').strip() or request.build_absolute_uri(reverse('github_oauth_callback'))

        # 1. Exchange code for access token
        token_url = "https://github.com/login/oauth/access_token"
        headers = {"Accept": "application/json"}
        data = {
            "client_id": client_id,
            "client_secret": client_secret,
            "code": code,
            "redirect_uri": redirect_uri,
        }
        res = requests.post(token_url, headers=headers, data=data)
        if res.status_code != 200:
            return self._render_popup_response(
                request,
                {"error": "Failed to exchange authorization code"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                oauth_session=state_session,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        res_data = res.json()
        access_token = res_data.get("access_token")
        if not access_token:
            return self._render_popup_response(
                request,
                {"error": res_data.get("error_description", "No access token in response")},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                oauth_session=state_session,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        # 2. Fetch user profile from GitHub
        user_url = "https://api.github.com/user"
        user_headers = {
            "Authorization": f"token {access_token}",
            "Accept": "application/vnd.github.v3+json"
        }
        user_res = requests.get(user_url, headers=user_headers)
        if user_res.status_code != 200:
            return self._render_popup_response(
                request,
                {"error": "Failed to fetch user profile from GitHub"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                oauth_session=state_session,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        github_user = user_res.json()
        github_uid = str(github_user.get("id"))
        github_username = github_user.get("login")
        github_email = github_user.get("email")
        is_verified_email = False

        # Always verify email ownership via GitHub /user/emails before auto-linking accounts
        try:
            emails_res = requests.get("https://api.github.com/user/emails", headers=user_headers, timeout=10)
            if emails_res.status_code == 200:
                emails_data = emails_res.json()
                if isinstance(emails_data, list):
                    verified_primary = None
                    verified_fallback = None
                    for em in emails_data:
                        if not isinstance(em, dict) or not em.get("verified") or not em.get("email"):
                            continue
                        if em.get("primary"):
                            verified_primary = em.get("email")
                            break
                        if not verified_fallback:
                            verified_fallback = em.get("email")
                    if verified_primary or verified_fallback:
                        github_email = verified_primary or verified_fallback
                        is_verified_email = True
        except Exception:
            pass

        is_synthetic_email = False
        if not github_email:
            github_email = f"{github_username}-{github_uid}@users.noreply.github.com"
            is_synthetic_email = True

        # 3. Associate or login
        user = None
        link_token = (state_payload.get('token') or '').strip()
        if link_token:
            # Decode JWT token to get the linking user
            try:
                from rest_framework_simplejwt.tokens import AccessToken
                decoded = AccessToken(link_token)
                user_id = decoded.get('user_id')
                from django.contrib.auth import get_user_model
                User = get_user_model()
                user = User.objects.filter(pk=user_id, is_active=True).first()
            except Exception:
                logger.exception("Failed to decode link token in GitHub OAuth callback")

        is_new_github_user = False
        if not user:
            # If not linking, check if there's a UserSocialAuth with this github_uid
            from social_django.models import UserSocialAuth
            social_auth = UserSocialAuth.objects.filter(provider='github', uid=github_uid).first()
            if social_auth:
                user = social_auth.user
            else:
                # Get or create user
                from django.contrib.auth import get_user_model
                User = get_user_model()
                # Only auto-link by email when GitHub explicitly verified the email address.
                if not is_synthetic_email:
                    existing_user = User.objects.filter(email__iexact=github_email, is_active=True).first()
                    if existing_user:
                        if is_verified_email:
                            user = existing_user
                        else:
                            return self._render_popup_response(
                                request,
                                {"error": "An account with this email already exists. Verify your email on GitHub or sign in with your existing method."},
                                status_code=400,
                                target_origin=target_origin,
                                nonce=nonce,
                                oauth_session=state_session,
                                desktop_redirect=desktop_redirect,
                                code_challenge=code_challenge,
                            )
                if not user:
                    # Create new user with unique username
                    candidate_username = github_username
                    while User.objects.filter(username__iexact=candidate_username).exists():
                        candidate_username = f"{github_username}_{secrets.token_hex(2)}"
                    user = User.objects.create_user(
                        username=candidate_username,
                        email=github_email,
                        password=secrets.token_urlsafe(32)
                    )
                    is_new_github_user = True

        # 4. Create / update the single GitHub link for this account.
        from social_django.models import UserSocialAuth
        from .github_connection import replace_other_github_connections

        replace_other_github_connections(user, github_uid)
        social_auth = UserSocialAuth.objects.filter(
            user=user, provider='github', uid=github_uid
        ).first()
        if not social_auth:
            social_auth = UserSocialAuth(user=user, provider='github', uid=github_uid)
        social_auth.extra_data = {
            "access_token": access_token,
            "login": github_username,
            "id": github_uid,
            "created_at": github_user.get("created_at"),
            "scope": res_data.get("scope", user_res.headers.get("X-OAuth-Scopes", ""))
        }
        social_auth.save()

        SandboxBootstrapService.ensure_personal_workspace(user)
        _record_user_auth_metadata(user, method='github', is_new=is_new_github_user)

        # 5. Render script payload to postMessage back to frontend (or redirect to desktop loopback)
        auth_payload = build_auth_payload(user)
        return self._render_popup_response(
            request,
            auth_payload,
            status_code=200,
            target_origin=target_origin,
            nonce=nonce,
            oauth_session=state_session,
            desktop_redirect=desktop_redirect,
            code_challenge=code_challenge,
        )


class GoogleOAuthStartView(APIView):
    """Initiate Google OAuth 2.0 Authorization Code flow (used by Desktop RFC 8252 PKCE flow)."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_start'

    def get(self, request):
        from django.conf import settings as dj_settings
        from django.shortcuts import redirect
        from django.urls import reverse

        client_id = dj_settings.SOCIAL_AUTH_GOOGLE_OAUTH2_KEY
        if not client_id:
            return Response({"error": "Google OAuth client ID not configured"}, status=500)

        req_origin = (request.GET.get('origin') or '').strip()
        target_origin = req_origin if _is_allowed_frontend_origin(req_origin) else dj_settings.FRONTEND_BASE_URL
        oauth_session = secrets.token_urlsafe(32)
        nonce = (request.GET.get('nonce') or '').strip()
        if not _valid_oauth_nonce(nonce):
            nonce = secrets.token_urlsafe(24)

        desktop_mode = (request.GET.get('desktop') or '').strip().lower() in ('1', 'true', 'yes')
        desktop_redirect = (request.GET.get('desktop_redirect') or '').strip()
        code_challenge = (request.GET.get('code_challenge') or '').strip()
        code_challenge_method = (request.GET.get('code_challenge_method') or '').strip()

        state_payload = {
            'origin': target_origin,
            'session': oauth_session,
            'nonce': nonce,
        }
        if (
            desktop_mode
            and _is_allowed_desktop_redirect(desktop_redirect)
            and _valid_code_challenge(code_challenge)
            and code_challenge_method == 'S256'
        ):
            state_payload['desktop_redirect'] = desktop_redirect
            state_payload['code_challenge'] = code_challenge

        state = 'glogin:' + signing.dumps(state_payload, salt='google_oauth_login')
        redirect_uri = (
            getattr(dj_settings, 'GOOGLE_REDIRECT_URI', None)
            or os.getenv('GOOGLE_REDIRECT_URI', '').strip()
            or request.build_absolute_uri(reverse('google_oauth_callback'))
        )

        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "prompt": "select_account",
        }
        auth_url = f"https://accounts.google.com/o/oauth2/v2/auth?{urlencode(params)}"
        response = redirect(auth_url)
        response["Cross-Origin-Opener-Policy"] = "unsafe-none"
        response.set_cookie(
            GOOGLE_OAUTH_SESSION_COOKIE,
            oauth_session,
            max_age=GITHUB_OAUTH_STATE_MAX_AGE,
            httponly=True,
            secure=not dj_settings.DEBUG or request.is_secure(),
            samesite="Lax",
        )
        return response


class GoogleOAuthResultView(APIView):
    """One-time PKCE code exchange for Desktop Google OAuth sign-in."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_callback'

    def post(self, request):
        return _redeem_desktop_oauth_exchange(request, 'google-oauth-desktop')


class GoogleOAuthCallbackView(APIView):
    """Complete Google OAuth 2.0 Authorization Code flow and return via desktop loopback PKCE or popup."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'oauth_callback'

    def _finish(self, request, payload, status_code=200, target_origin=None, nonce=None, desktop_redirect=None, code_challenge=None):
        import json
        from django.http import HttpResponse

        payload_with_source = {**payload, "source": "google-oauth"}
        if (
            _is_allowed_desktop_redirect(desktop_redirect)
            and _valid_code_challenge(code_challenge)
            and _valid_oauth_nonce(nonce)
        ):
            return _render_desktop_oauth_redirect(
                desktop_redirect,
                payload_with_source,
                nonce,
                code_challenge,
                'google-oauth-desktop',
                cookie_name=GOOGLE_OAUTH_SESSION_COOKIE,
            )

        req_origin = target_origin or request.headers.get("Origin") or request.GET.get("origin")
        resolved_origin = req_origin if _is_allowed_frontend_origin(req_origin) else settings.FRONTEND_BASE_URL
        target_origin_json = json.dumps(resolved_origin)
        payload_str = json.dumps(payload_with_source).replace("<", "\\u003c")
        status_message = "Authentication failed. Closing..." if payload.get("error") else "Authentication complete. Redirecting..."
        html_content = f"""
        <!DOCTYPE html>
        <html>
        <head><title>Authentication Redirect</title></head>
        <body>
            <p>{status_message}</p>
            <script>
                try {{
                    const payload = {payload_str};
                    if (window.opener) {{
                        window.opener.postMessage(payload, {target_origin_json});
                    }}
                }} catch (e) {{}}
                setTimeout(function() {{ window.close(); }}, 150);
            </script>
        </body>
        </html>
        """
        response = HttpResponse(html_content, status=status_code)
        response["Cross-Origin-Opener-Policy"] = "unsafe-none"
        return response

    def get(self, request):
        import requests
        from django.conf import settings as dj_settings
        from django.urls import reverse

        state = request.GET.get('state') or ''
        if not state.startswith('glogin:'):
            return self._finish(request, {"error": "Invalid or expired OAuth state"}, status_code=400)

        try:
            state_payload = signing.loads(
                state[len('glogin:'):],
                salt='google_oauth_login',
                max_age=GITHUB_OAUTH_STATE_MAX_AGE,
            )
            if not isinstance(state_payload, dict):
                raise signing.BadSignature("Invalid state payload")
        except signing.BadSignature:
            return self._finish(request, {"error": "Invalid or expired OAuth state"}, status_code=400)

        target_origin = state_payload.get('origin')
        nonce = state_payload.get('nonce')
        desktop_redirect = state_payload.get('desktop_redirect')
        code_challenge = state_payload.get('code_challenge')
        state_session = (state_payload.get('session') or '').strip()
        cookie_session = (request.COOKIES.get(GOOGLE_OAUTH_SESSION_COOKIE) or '').strip()
        if not cookie_session or not state_session or not hmac.compare_digest(cookie_session, state_session):
            return self._finish(
                request,
                {"error": "Invalid or expired OAuth session"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        oauth_error = request.GET.get('error_description') or request.GET.get('error')
        if oauth_error:
            return self._finish(
                request,
                {"error": oauth_error},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        code = request.GET.get('code')
        if not code:
            return self._finish(
                request,
                {"error": "No code provided"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        client_id = dj_settings.SOCIAL_AUTH_GOOGLE_OAUTH2_KEY
        client_secret = dj_settings.SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET
        if not client_id or not client_secret:
            return self._finish(
                request,
                {"error": "Google OAuth credentials are not configured on the server"},
                status_code=500,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        redirect_uri = (
            getattr(dj_settings, 'GOOGLE_REDIRECT_URI', None)
            or os.getenv('GOOGLE_REDIRECT_URI', '').strip()
            or request.build_absolute_uri(reverse('google_oauth_callback'))
        )

        token_res = requests.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "code": code,
                "grant_type": "authorization_code",
                "redirect_uri": redirect_uri,
            },
            timeout=15,
        )
        if token_res.status_code != 200:
            return self._finish(
                request,
                {"error": "Failed to exchange Google authorization code"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        access_token = token_res.json().get("access_token")
        if not access_token:
            return self._finish(
                request,
                {"error": "No access token returned by Google"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        try:
            backend = load_backend(load_strategy(request), 'google-oauth2', redirect_uri=None)
            existing_ids = set(User.objects.filter(social_auth__provider='google-oauth2').values_list('pk', flat=True))
            user = backend.do_auth(access_token)
            is_new = bool(user and user.pk not in existing_ids and (timezone.now() - user.date_joined) < timedelta(seconds=60))
        except (MissingBackend, AuthTokenError, AuthForbidden) as exc:
            logger.warning("Google desktop OAuth failed: %s", exc)
            return self._finish(
                request,
                {"error": "Google authentication failed"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )
        except Exception as exc:
            logger.error("Unexpected error in Google desktop OAuth: %s", exc)
            return self._finish(
                request,
                {"error": "Google authentication failed"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        if not user or not user.is_active:
            return self._finish(
                request,
                {"error": "Google authentication failed"},
                status_code=400,
                target_origin=target_origin,
                nonce=nonce,
                desktop_redirect=desktop_redirect,
                code_challenge=code_challenge,
            )

        _record_user_auth_metadata(user, method='google', request=request, is_new=is_new)
        SandboxBootstrapService.ensure_personal_workspace(user)
        return self._finish(
            request,
            build_auth_payload(user),
            status_code=200,
            target_origin=target_origin,
            nonce=nonce,
            desktop_redirect=desktop_redirect,
            code_challenge=code_challenge,
        )


class TokenRefreshView(APIView):
    """Refreshes access token only if the user exists and is active in database."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'token_refresh'

    def post(self, request):
        refresh_token = request.data.get('refresh')
        if not refresh_token:
            return Response({'error': 'Refresh token is required'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            token = RefreshToken(refresh_token)
            user_id = token.get('user_id')
            User = get_user_model()
            user = User.objects.filter(uuid=user_id).first()
            if not user or not user.is_active:
                return Response({'error': 'User not found or inactive'}, status=status.HTTP_401_UNAUTHORIZED)
            access = str(token.access_token)
            return Response({'access': access})
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_401_UNAUTHORIZED)

