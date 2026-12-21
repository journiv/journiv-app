"""
OIDC authentication endpoints.
"""

import base64
import hashlib
import hmac
import html
import re
import uuid
from typing import Annotated, Any, Literal, Optional
from urllib.parse import urlencode, urlparse

from authlib.integrations.starlette_client import OAuthError
from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import HTMLResponse, RedirectResponse
from joserfc.errors import JoseError
from sqlmodel import Session, select

from app.core.auth_cookies import (
    AUTH_CLIENT_HEADER,
    AuthClient,
    deliver_refresh_token,
)
from app.core.auth_tokens import issue_refresh_token
from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import AccountInactiveError
from app.core.logging_config import log_error, log_info, log_user_action, log_warning
from app.core.oidc import build_pkce, oauth
from app.core.security import create_access_token
from app.models.external_identity import ExternalIdentity
from app.schemas.auth import LoginResponse, OidcTicketExchangeRequest
from app.services.user_service import UserService

router = APIRouter(prefix="/auth/oidc", tags=["authentication"])

REACT_FRONTEND = "react"
LEGACY_FRONTEND = "legacy"
MOBILE_FRONTEND = "mobile"

# The mobile app finishes sign-in on this deep link. It is fixed: nothing a
# request supplies can change where a ticket is sent.
MOBILE_FINISH_URL = "journiv://oidc-finish"

# PKCE between the app and this server (RFC 7636 S256, base64url, no padding).
# The verifier stays in the app; only someone holding it can redeem a ticket
# issued to a mobile sign-in, so an intercepted deep link is useless.
_APP_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{43,128}")
_APP_STATE = re.compile(r"[A-Za-z0-9_-]{16,128}")
_APP_VERIFIER = re.compile(r"[A-Za-z0-9._~-]{43,128}")

# Session key for the expired-sign-in page: lets it offer the app a link back
# when the state is gone. Holds only the app's own state value.
_MOBILE_HINT_SESSION_KEY = "journiv_oidc_mobile_app_state"


class _OidcFailure(HTTPException):
    """A callback failure the mobile app gets as an error code on its deep link."""

    def __init__(self, status_code: int, detail: str, code: str) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


def _mobile_finish_url(app_state: str, **params: str) -> str:
    return f"{MOBILE_FINISH_URL}?{urlencode({**params, 'app_state': app_state})}"


def _s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _expired_sign_in_page(app_state: Optional[str]) -> HTMLResponse:
    """Shown when the state is unknown, instead of raw JSON in a login window."""
    link = ""
    if app_state and _APP_STATE.fullmatch(app_state):
        href = html.escape(
            _mobile_finish_url(app_state, error="invalid_state"), quote=True
        )
        link = f'<p><a href="{href}">Return to the Journiv app</a></p>'
    body = (
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        "<title>Sign-in expired</title></head><body>"
        "<h1>Sign-in expired</h1>"
        "<p>Close this window and try signing in to Journiv again.</p>"
        f"{link}</body></html>"
    )
    return HTMLResponse(body, status_code=400)


def _request_frontend(request: Request) -> str:
    """Identify the initiating UI without accepting an arbitrary redirect."""
    referer = request.headers.get("referer")
    if not referer:
        return REACT_FRONTEND

    parsed = urlparse(referer)
    if parsed.scheme != request.url.scheme or parsed.netloc != request.url.netloc:
        return REACT_FRONTEND
    if parsed.path == "/legacy" or parsed.path.startswith("/legacy/"):
        return LEGACY_FRONTEND
    return REACT_FRONTEND


def _frontend_url(request: Request, frontend: str, path: str) -> str:
    """Build one of the two fixed same-origin frontend destinations."""
    if settings.domain_name:
        base_url = f"{settings.domain_scheme}://{settings.domain_name}"
    else:
        base_url = str(request.base_url).rstrip("/")
    prefix = "/legacy" if frontend == LEGACY_FRONTEND else ""
    return f"{base_url}{prefix}{path}"


def register_oidc_provider():
    """Register OIDC provider from discovery metadata."""
    if settings.oidc_enabled:
        try:
            client_kwargs = {"scope": settings.oidc_scopes}

            # Disable SSL verification for local development with self-signed certificates
            # Never disable SSL verification in production!
            if settings.oidc_disable_ssl_verify:
                if settings.environment == "production":
                    raise ValueError(
                        "OIDC_DISABLE_SSL_VERIFY cannot be enabled in production. "
                        "SSL verification must be enabled for security."
                    )

                import ssl

                # Create unverified SSL context for httpx
                ssl_context = ssl.create_default_context()
                ssl_context.check_hostname = False
                ssl_context.verify_mode = ssl.CERT_NONE

                client_kwargs["verify"] = ssl_context
                log_warning(
                    f"OIDC: SSL verification disabled for {settings.oidc_issuer} "
                    "(development only - never use in production!)"
                )

            oauth.register(
                name="journiv_oidc",
                server_metadata_url=f"{settings.oidc_issuer}/.well-known/openid-configuration",
                client_id=settings.oidc_client_id,
                client_secret=settings.oidc_client_secret,
                client_kwargs=client_kwargs,
            )
            log_info(f"OIDC provider registered: {settings.oidc_issuer}")
        except Exception as exc:
            log_error(f"Failed to register OIDC provider: {exc}")
    else:
        log_info("OIDC authentication is disabled")


# Register provider immediately when module is imported
register_oidc_provider()


@router.get(
    "/login",
    response_class=RedirectResponse,
    status_code=status.HTTP_302_FOUND,
    responses={
        302: {"description": "Redirect to the OIDC provider authorization endpoint"},
        400: {"description": "Invalid mobile sign-in parameters"},
        404: {"description": "OIDC authentication is not enabled"},
    },
)
async def oidc_login(
    request: Request,
    client: Annotated[Optional[Literal["mobile"]], Query()] = None,
    app_challenge: Annotated[Optional[str], Query()] = None,
    app_state: Annotated[Optional[str], Query()] = None,
):
    """
    Initiate OIDC login flow.

    Redirects to the OIDC provider's authorization endpoint with PKCE challenge.

    The mobile app adds `client=mobile`, `app_challenge` (base64url SHA-256 of
    a verifier it keeps) and `app_state`. It then gets
    `journiv://oidc-finish?ticket=...&app_state=...`, or `error=...` instead
    of a ticket, and must send the verifier to /exchange. The identity
    provider's redirect URI is the same for every client.
    """
    if not settings.oidc_enabled:
        raise HTTPException(
            status_code=404, detail="OIDC authentication is not enabled"
        )

    if client == "mobile":
        if not app_challenge or not _APP_CHALLENGE.fullmatch(app_challenge):
            raise HTTPException(status_code=400, detail="Invalid app_challenge")
        if not app_state or not _APP_STATE.fullmatch(app_state):
            raise HTTPException(status_code=400, detail="Invalid app_state")
        frontend = MOBILE_FRONTEND
        request.session[_MOBILE_HINT_SESSION_KEY] = app_state
    else:
        if app_challenge is not None or app_state is not None:
            raise HTTPException(
                status_code=400,
                detail="app_challenge and app_state need client=mobile",
            )
        frontend = _request_frontend(request)
        request.session.pop(_MOBILE_HINT_SESSION_KEY, None)

    # Generate state, nonce, and PKCE challenge
    state = uuid.uuid4().hex
    nonce = uuid.uuid4().hex
    verifier, challenge = build_pkce()

    # Store state, nonce, and verifier in cache with 180 second TTL
    request.app.state.cache.set(
        f"oidc:{state}",
        {
            "nonce": nonce,
            "verifier": verifier,
            "frontend": frontend,
            "app_challenge": app_challenge,
            "app_state": app_state,
        },
        ex=180,
    )

    # Build redirect and authorize
    redirect_uri = settings.oidc_redirect_uri
    log_info(f"Initiating OIDC login, redirect_uri={redirect_uri}")

    return await oauth.journiv_oidc.authorize_redirect(
        request,
        redirect_uri=redirect_uri,
        state=state,
        code_challenge=challenge,
        code_challenge_method="S256",
        nonce=nonce,
    )


@router.get(
    "/callback",
    response_class=RedirectResponse,
    status_code=status.HTTP_307_TEMPORARY_REDIRECT,
    responses={
        307: {
            "description": "Redirect to the SPA, or to journiv://oidc-finish for the mobile app, with a one-time login ticket or (mobile) an error code"
        },
        400: {
            "description": "Invalid or expired state parameter (an HTML page), token exchange failed, invalid ID token, or missing OIDC claims"
        },
        403: {"description": "User provisioning failed"},
        404: {"description": "OIDC authentication is not enabled"},
    },
)
async def oidc_callback(
    request: Request, session: Annotated[Session, Depends(get_session)]
):
    """
    OIDC callback endpoint.

    Handles the redirect from the OIDC provider, exchanges the authorization
    code, validates the ID token, finds or provisions the user, and redirects
    with a one-time ticket. Tokens are minted only when /exchange redeems it.

    For a mobile sign-in, every failure after the state is found redirects to
    `journiv://oidc-finish?error=<code>&app_state=...` so the app can show it.
    """
    if not settings.oidc_enabled:
        raise HTTPException(
            status_code=404, detail="OIDC authentication is not enabled"
        )

    # Atomically consume state parameter (one-time use)
    state = request.query_params.get("state")
    cached_data = request.app.state.cache.getdel(f"oidc:{state}") if state else None

    if not state or not cached_data:
        log_error(
            "Invalid or expired OIDC state",
            request_id=getattr(request.state, "request_id", None),
        )
        return _expired_sign_in_page(request.session.pop(_MOBILE_HINT_SESSION_KEY, None))

    frontend = cached_data.get("frontend", REACT_FRONTEND)
    if frontend != MOBILE_FRONTEND:
        return await _complete_callback(request, session, cached_data)

    request.session.pop(_MOBILE_HINT_SESSION_KEY, None)
    app_state = cached_data["app_state"]
    try:
        return await _complete_callback(request, session, cached_data)
    except _OidcFailure as exc:
        log_info(f"OIDC mobile sign-in failed ({exc.code}); returning to the app")
        return RedirectResponse(
            _mobile_finish_url(app_state, error=exc.code), status_code=307
        )
    except Exception as exc:
        log_error(exc, request_id=getattr(request.state, "request_id", None))
        return RedirectResponse(
            _mobile_finish_url(app_state, error="server_error"), status_code=307
        )


async def _complete_callback(
    request: Request, session: Session, cached_data: dict[str, Any]
) -> RedirectResponse:
    """Everything after the state is found. Raises _OidcFailure on a known failure."""
    try:
        # Exchange authorization code for tokens
        token = await oauth.journiv_oidc.authorize_access_token(
            request,
            code_verifier=cached_data["verifier"],
        )
    except OAuthError as exc:
        log_error(f"OIDC token exchange failed: {exc.error}")
        raise _OidcFailure(
            400, f"OIDC authentication failed: {exc.error}", "token_exchange"
        ) from None
    except JoseError as exc:
        # Bad signature, wrong nonce, issuer or audience, expired, and so on
        log_error(f"OIDC ID token rejected: {exc}")
        raise _OidcFailure(
            400, "OIDC authentication failed: invalid ID token", "invalid_token"
        ) from None

    # Extract claims from ID token or userinfo
    claims = token.get("userinfo") or token.get("id_token_claims") or {}

    # Some providers require an explicit userinfo call
    if not claims:
        try:
            claims = await oauth.journiv_oidc.userinfo(token=token)
        except Exception as exc:
            log_error(f"Failed to fetch OIDC userinfo: {exc}")
            raise _OidcFailure(
                400, "Failed to retrieve user information", "token_exchange"
            ) from None

    # Verify nonce if present
    if claims.get("nonce") and claims["nonce"] != cached_data["nonce"]:
        log_error(
            "OIDC nonce mismatch",
            request_id=getattr(request.state, "request_id", None),
        )
        raise _OidcFailure(400, "Invalid nonce", "invalid_nonce")

    # Extract user information
    issuer = claims.get("iss") or oauth.journiv_oidc.server_metadata["issuer"]
    subject = claims.get("sub")
    email = claims.get("email")
    name = claims.get("name") or claims.get("preferred_username")
    picture = claims.get("picture")

    if not subject:
        log_error("OIDC claims missing 'sub' field")
        raise _OidcFailure(
            400, "Invalid OIDC claims: missing subject", "invalid_claims"
        )

    # If oidc_require_verified_email is True (default), then Require email to be verified by the IDP before allowing account linking/login
    if (
        settings.oidc_require_verified_email
        and email
        and not claims.get("email_verified", False)
    ):
        log_error(
            f"OIDC login failed: Email {email} not verified by identity provider.",
            subject=subject,
        )
        raise _OidcFailure(
            403, "Email not verified by identity provider", "email_not_verified"
        )

    # Normalize email to lowercase immediately after security checks
    # This ensures consistency for all subsequent database lookups (Issue #166 and #171 comment)
    if email:
        email = email.lower()

    # Get or create user from external identity
    user_service = UserService(session)

    # Check if this is the first user (bootstrap override)
    is_first = user_service.is_first_user()

    # If not first user, check signup/auto-provision settings
    if not is_first and settings.disable_signup:
        # Check if external identity already exists (User is already OIDC-linked)
        statement = select(ExternalIdentity).where(
            ExternalIdentity.issuer == issuer, ExternalIdentity.subject == subject
        )
        external_identity = session.exec(statement).first()

        # Check if a local user (admin-created) exists with the same email.
        # This allows existing users to log in/link SSO even if signup is disabled,
        # ensuring the admin's user management action is respected.
        local_user_by_email = None
        if email:
            local_user_by_email = user_service.get_user_by_email(email)

        # Allow OIDC auto-provisioning even when DISABLE_SIGNUP=true
        # Block login ONLY if:
        # 1. No external identity exists, AND
        # 2. No local user exists, AND
        # 3. OIDC auto-provision is disabled
        #
        # This allows OIDC users to auto-register even when password signup is disabled
        can_oidc_provision = settings.oidc_auto_provision and settings.oidc_enabled

        if not external_identity and not local_user_by_email and not can_oidc_provision:
            log_warning(
                "OIDC login rejected because no existing user/identity found and auto-provision is disabled",
                issuer=issuer,
                subject=subject,
                user_email=email,
                oidc_auto_provision=settings.oidc_auto_provision,
            )
            raise _OidcFailure(
                403,
                "Sign up is disabled and your account is not registered",
                "provisioning_denied",
            )

    try:
        # First user always gets provisioned as admin (bootstrap override)
        # Otherwise, respect oidc_auto_provision setting
        # This function handles linking the ExternalIdentity to an existing local user if found.
        user = user_service.get_or_create_user_from_oidc(
            issuer=issuer,
            subject=subject,
            email=email,
            name=name,
            picture=picture,
            auto_provision=is_first or settings.oidc_auto_provision,
        )
    except AccountInactiveError:
        raise _OidcFailure(403, "User account is inactive", "account_inactive") from None
    except Exception as exc:
        log_error(f"Failed to provision user from OIDC: {exc}")
        raise _OidcFailure(403, str(exc), "provisioning_denied") from None

    if not user.is_active:
        log_warning("OIDC login rejected for an inactive account", user_email=user.email)
        raise _OidcFailure(403, "User account is inactive", "account_inactive")

    # Get user timezone
    timezone = user_service.get_user_timezone(user.id)

    # Build user payload with OIDC flag
    user_payload = {
        "id": str(user.id),
        "email": user.email,
        "name": user.name,
        "is_active": user.is_active,
        "time_zone": timezone,
        "created_at": user.created_at.isoformat() if user.created_at else None,
        "updated_at": user.updated_at.isoformat() if user.updated_at else None,
        "is_oidc_user": True,  # Flag to indicate this user logged in via OIDC
    }

    frontend = cached_data.get("frontend", REACT_FRONTEND)

    # Create one-time login ticket (60 second TTL). It holds no tokens: they
    # are minted at /exchange, once the client (and for mobile, the app's
    # PKCE verifier) is known.
    ticket = uuid.uuid4().hex
    request.app.state.cache.set(
        f"ticket:{ticket}",
        {
            "user_id": str(user.id),
            "user": user_payload,
            "frontend": frontend,
            "app_challenge": cached_data.get("app_challenge"),
        },
        ex=60,
    )

    log_user_action(
        user.email,
        "logged in via OIDC",
        request_id=getattr(request.state, "request_id", None),
    )

    if frontend == MOBILE_FRONTEND:
        log_info(f"OIDC login successful for {user.email}, returning to the app")
        return RedirectResponse(
            _mobile_finish_url(cached_data["app_state"], ticket=ticket),
            status_code=307,
        )

    # The validated state carries only one of two fixed UI targets. React is the
    # default; a flow initiated from /legacy/ returns to Flutter so its separate
    # browser session store can exchange the one-time ticket itself.
    finish_path = _frontend_url(request, frontend, "/oidc-finish")
    finish_url = _frontend_url(
        request,
        frontend,
        f"/oidc-finish?ticket={ticket}",
    )

    log_info(f"OIDC login successful for {user.email}, redirecting to {finish_path}")

    return RedirectResponse(url=finish_url)


@router.post(
    "/exchange",
    response_model=LoginResponse,
    response_model_exclude_none=True,
    responses={
        400: {"description": "Invalid or expired ticket, or a missing or wrong app_verifier"},
        401: {"description": "User account is inactive or no longer exists"},
        404: {"description": "OIDC authentication is not enabled"},
    },
)
async def oidc_exchange(
    request: Request,
    response: Response,
    body: OidcTicketExchangeRequest,
    session: Annotated[Session, Depends(get_session)],
    client: Annotated[AuthClient, Header(alias=AUTH_CLIENT_HEADER)] = "legacy",
):
    """
    Exchange a one-time ticket for authentication credentials.

    The SPA calls this endpoint with the ticket received from the callback redirect.
    Tickets are single-use and expire after 60 seconds. A missing or malformed
    body is a 422 (FastAPI request validation); a well-formed but unknown or
    expired ticket is a 400. Legacy clients receive the refresh token in the
    response body; the PWA receives it only as an HttpOnly cookie.

    A ticket from a mobile sign-in is redeemed only with `X-Journiv-Client:
    mobile` and the `app_verifier` matching the `app_challenge` sent to
    /login; it is spent either way. Mobile tokens can't be obtained with a
    ticket from a browser sign-in.
    """
    if not settings.oidc_enabled:
        raise HTTPException(
            status_code=404, detail="OIDC authentication is not enabled"
        )

    ticket = body.ticket

    # Atomically retrieve and delete ticket data from cache (one-time use)
    ticket_data = request.app.state.cache.getdel(f"ticket:{ticket}")

    # A ticket without "user_id" was written by an older version during an
    # upgrade (it lives 60 seconds); the user simply signs in again.
    if not ticket_data or "user_id" not in ticket_data:
        log_error(
            "Invalid or expired OIDC ticket",
            request_id=getattr(request.state, "request_id", None),
        )
        raise HTTPException(status_code=400, detail="Invalid or expired ticket")

    is_mobile_ticket = ticket_data.get("frontend") == MOBILE_FRONTEND
    if is_mobile_ticket != (client == "mobile"):
        log_warning("OIDC ticket redeemed by the wrong kind of client")
        raise HTTPException(status_code=400, detail="Invalid or expired ticket")
    if is_mobile_ticket:
        verifier = body.app_verifier
        challenge = ticket_data.get("app_challenge") or ""
        if (
            not verifier
            or not _APP_VERIFIER.fullmatch(verifier)
            or not hmac.compare_digest(_s256(verifier), challenge)
        ):
            log_warning("OIDC mobile ticket rejected: app_verifier mismatch")
            raise HTTPException(status_code=400, detail="Invalid app_verifier")

    user = UserService(session).get_user_by_id(ticket_data["user_id"])
    if not user or not user.is_active:
        raise HTTPException(
            status_code=401,
            detail="User account is inactive",
            headers={"WWW-Authenticate": "Bearer"},
        )

    access_token = create_access_token(data={"sub": str(user.id)})
    refresh_token = issue_refresh_token(user.id, user.token_version, client)
    response_refresh_token = deliver_refresh_token(response, refresh_token, client)

    return LoginResponse(
        access_token=access_token,
        refresh_token=response_refresh_token,
        token_type="bearer",
        user=ticket_data["user"],
    )


@router.get(
    "/logout",
    responses={
        404: {"description": "OIDC authentication is not enabled"},
        500: {"description": "OIDC logout failed"},
    },
)
async def oidc_logout(request: Request):
    """
    OIDC logout endpoint with Single Sign-Out (SSO).

    Redirects to the OIDC provider's end_session_endpoint to clear the provider's session,
    then redirects back to Journiv's post-logout page.
    """
    if not settings.oidc_enabled:
        raise HTTPException(
            status_code=404, detail="OIDC authentication is not enabled"
        )

    try:
        # Get provider metadata
        metadata = oauth.journiv_oidc.server_metadata
        end_session_endpoint = metadata.get("end_session_endpoint")

        # Keep React as the normal destination while allowing the temporary
        # legacy UI to complete its own logout journey.
        post_logout_redirect_uri = _frontend_url(
            request,
            _request_frontend(request),
            "/login?logout=success",
        )

        if end_session_endpoint:
            # Properly encode query parameters for OIDC logout URL
            # Include client_id for proper OIDC logout flow (required by some providers)
            logout_params = urlencode(
                {
                    "post_logout_redirect_uri": post_logout_redirect_uri,
                    "client_id": settings.oidc_client_id,
                }
            )
            logout_url = f"{end_session_endpoint}?{logout_params}"

            log_info(f"Redirecting to OIDC provider logout: {logout_url}")
            return RedirectResponse(url=logout_url)
        else:
            # Provider doesn't support end_session_endpoint, just redirect to login
            log_info(
                "OIDC provider doesn't support end_session_endpoint, performing local logout"
            )
            return RedirectResponse(url=post_logout_redirect_uri)

    except Exception as exc:
        log_error(f"OIDC logout failed: {exc}")
        raise HTTPException(status_code=500, detail="OIDC logout failed") from None
