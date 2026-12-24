"""
Shared API dependencies.
"""
import hashlib
import logging
import uuid
from importlib import import_module
from typing import Annotated, Any, Dict, Optional, cast

from fastapi import Cookie, Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from fastapi.security.utils import get_authorization_scheme_param
from jwt import ExpiredSignatureError, PyJWTError
from sqlmodel import Session, select

from app.core.config import settings
from app.core.database import get_session
from app.core.scoped_cache import ScopedCache
from app.core.security import verify_token
from app.middleware.request_logging import request_id_ctx
from app.models.enums import UserRole
from app.models.user import User
from app.services.user_service import UserService

logger = logging.getLogger(__name__)

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/token")

# Alias for database session dependency
get_db = get_session

_user_cache: Optional[ScopedCache] = None


def _get_user_cache() -> Optional[ScopedCache]:
    if not settings.redis_url:
        return None
    global _user_cache
    if _user_cache is None:
        _user_cache = ScopedCache(namespace="user_cache")
    return _user_cache


def invalidate_request_auth_cache(request: Request) -> None:
    """Drop the cached user snapshot associated with this request's token."""
    cache = _get_user_cache()
    if not cache:
        return

    auth_header = request.headers.get("Authorization")
    token_value = None
    if auth_header and auth_header.lower().startswith("bearer "):
        token_value = auth_header.split(" ", 1)[1].strip()
    if not token_value:
        token_value = request.cookies.get("access_token")
    if token_value:
        token_hash = hashlib.sha256(token_value.encode("utf-8")).hexdigest()
        cache.delete(scope_id=token_hash, cache_type="auth")


def get_request_id() -> str:
    """
    Dependency to get the current request ID from context.

    This can be used in endpoints to access the request ID for logging or other purposes.

    Usage:
        @router.get("/example")
        async def example(request_id: Annotated[str, Depends(get_request_id)]):
            logger.info(f"Processing request {request_id}")

    Returns:
        The current request ID, or 'unknown' if not in a request context.
    """
    return request_id_ctx.get()


async def get_current_user(
    token: Annotated[Optional[str], Depends(oauth2_scheme)],
    session: Annotated[Session, Depends(get_session)],
    cookie_token: Annotated[Optional[str], Cookie(alias="access_token")] = None,
) -> User:
    """
    Dependency to get the current authenticated user from the token.
    Raises HTTPException with status 401 if authentication fails or token is revoked.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    def _unauthorized(detail: str = "Could not validate credentials") -> HTTPException:
        return HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=detail,
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Use token from Authorization header or cookie (web video streaming)
    token_to_use = token or cookie_token
    if token_to_use is None:
        raise credentials_exception

    try:
        # Verify token signature and expiration
        payload = verify_token(token_to_use, "access")
        user_id = payload.get("sub")

        # Validate claim types
        if not isinstance(user_id, str) or not user_id:
            raise credentials_exception
        user_id = str(user_id)

    except HTTPException:
        raise
    except ExpiredSignatureError:
        logger.info("Expired token presented", extra={"user_id": locals().get('user_id')})
        raise credentials_exception from None
    except PyJWTError as e:
        logger.warning("JWT error during token validation", extra={"error": str(e)})
        raise credentials_exception from None
    except Exception as e:
        logger.error("Unexpected token validation error", extra={"error": str(e)})
        raise credentials_exception from None

    token_hash = hashlib.sha256(token_to_use.encode("utf-8")).hexdigest()
    cache = _get_user_cache()
    if cache:
        deleted_marker = cache.get(scope_id=user_id, cache_type="deleted")
        if deleted_marker:
            raise credentials_exception
        cached_user = cache.get(scope_id=token_hash, cache_type="auth")
        if cached_user:
            try:
                user = User.model_validate(cached_user)
                if not user.is_active:
                    raise credentials_exception
                return user
            except Exception:
                cache.delete(scope_id=token_hash, cache_type="auth")

    # Get user from database
    user = UserService(session).get_user_by_id(user_id)
    if user is None:
        raise credentials_exception

    # Check if user is active
    if not user.is_active:
        logger.info("Inactive user access attempt", extra={"user_id": user_id})
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is inactive"
        )

    if cache:
        cache.set(
            scope_id=token_hash,
            cache_type="auth",
            value=user.model_dump(mode="json"),
            ttl_seconds=settings.auth_user_cache_ttl_seconds,
        )
    return user


async def get_current_user_optional(
    request: Request,
    session: Annotated[Session, Depends(get_session)],
) -> Optional[User]:
    """Resolve the current user if credentials are present and valid, else None.

    Never raises. For endpoints that must succeed for any caller (e.g.
    logout) but should still attribute the action when a valid session
    happens to be present.

    Bearer header only. `get_current_user`'s `access_token` cookie fallback
    is deliberately NOT forwarded (`cookie_token=None`): that fallback is
    dead code today only because the `oauth2_scheme` above it has
    `auto_error=True` and rejects a header-less request first
    (frontend/docs/known-gaps.md). This dependency must tolerate missing
    credentials, so it parses only the Authorization header directly; passing
    a cookie through would reactivate ambient cookie authentication on an
    unauthenticated endpoint and publish `access_token` as a documented cookie
    parameter in the OpenAPI schema. Journiv never sets that cookie, so this
    costs nothing.
    """
    scheme, token = get_authorization_scheme_param(
        request.headers.get("Authorization")
    )
    if scheme.lower() != "bearer":
        token = None
    try:
        return await get_current_user(
            token=token, session=session, cookie_token=None
        )
    except HTTPException:
        return None
    except Exception:
        logger.exception("Optional authentication failed")
        return None


async def get_current_user_detached(
    token: Annotated[Optional[str], Depends(oauth2_scheme)],
    cookie_token: Annotated[Optional[str], Cookie(alias="access_token")] = None,
) -> User:
    """
    Dependency to get the current authenticated user without an open DB session.

    This is suitable for long-running requests (e.g., streaming proxies) where
    holding a DB connection open is undesirable.

    WARNING: The returned User object is DETACHED from any session.
    Accessing lazy-loaded relationships will fail.
    """
    # Reuse authentication logic for token validation and cache
    # First, validate credentials (reusing logic logic from get_current_user conceptually)
    # We duplicate some logic here to avoid the dependency on get_session

    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    token_to_use = token or cookie_token
    if token_to_use is None:
        raise credentials_exception

    try:
        payload = verify_token(token_to_use, "access")
        user_id = payload.get("sub")

        # Strict subject validation: sub must be a non-empty string
        # that parses as a valid UUID. This prevents injection and
        # invalid format issues from reaching the DB layer.
        try:
            if not isinstance(user_id, str) or not user_id:
                raise credentials_exception
            uuid.UUID(user_id)
        except (ValueError, TypeError):
            # Log this as a potential security event
            logger.warning(f"Invalid user_id format in token: {user_id}")
            raise credentials_exception from None

        if not user_id:
            raise credentials_exception

    except Exception:
        # treat all token errors as 401
        raise credentials_exception from None

    # Check cache
    token_hash = hashlib.sha256(token_to_use.encode("utf-8")).hexdigest()
    cache = _get_user_cache()
    if cache:
        deleted_marker = cache.get(scope_id=user_id, cache_type="deleted")
        if deleted_marker:
            raise credentials_exception
        cached_user = cache.get(scope_id=token_hash, cache_type="auth")
        if cached_user:
            try:
                user = User.model_validate(cached_user)
                if not user.is_active:
                    raise credentials_exception
                return user
            except Exception:
                cache.delete(scope_id=token_hash, cache_type="auth")

    # If not in cache, fetch from DB using a short-lived session context
    from app.core.database import get_session_context

    with get_session_context() as session:
        user = UserService(session).get_user_by_id(user_id)
        if user:
            # Refresh to load immediate attributes (though should be loaded by default)
            session.refresh(user)
            # Expunge from session so it can be used after session closes
            session.expunge(user)

    if user is None:
        raise credentials_exception

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is inactive"
        )

    # Populate cache
    if cache:
        cache.set(
            scope_id=token_hash,
            cache_type="auth",
            value=user.model_dump(mode="json"),
            ttl_seconds=settings.auth_user_cache_ttl_seconds,
        )

    return user



async def get_plus_factory(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """
    Dependency for Plus-protected endpoints.

    Returns verified license_data dict to pass directly to Plus services.
    Only available in inline mode (PLUS_MODE=inline, .so loaded in process).
    In proxy mode the Plus router handles its own license validation on the sidecar.

    Raises:
        HTTPException 503: Plus not available or running in proxy mode
        HTTPException 403: No license found or license verification failed
    """
    from app.core.config import JOURNIV_PLUS_DOC_URL
    from app.plus import PLUS_AVAILABLE, PLUS_MODE

    if not PLUS_AVAILABLE or PLUS_MODE != "inline":
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "plus_not_available",
                "message": "Plus features are not available in this deployment.",
                "upgrade_url": JOURNIV_PLUS_DOC_URL,
            },
        )

    from app.models.instance_detail import InstanceDetail

    instance = session.exec(select(InstanceDetail)).first()
    if not instance:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "no_instance", "message": "Instance not initialized."},
        )

    if not instance.signed_license:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error": "license_required",
                "message": "Journiv Plus license required.",
                "upgrade_url": JOURNIV_PLUS_DOC_URL,
            },
        )

    try:
        # verify_license_signature lives inside the compiled .so and is
        # reachable via its module path when loaded in inline mode.
        security_module = import_module("app.plus.core.security")
        verify_license_signature = security_module.verify_license_signature

        license_data_raw = verify_license_signature(
            signed_license_base64=instance.signed_license,
            install_id=str(instance.install_id),
        )
        if not isinstance(license_data_raw, dict):
            raise ValueError("Invalid license payload")
        license_data = cast(Dict[str, Any], license_data_raw)
        return license_data
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Plus license verification failed: %s", e)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "license_invalid", "message": "License verification failed."},
        ) from None


# Paid Plus tiers. "member" is the free / unlicensed state. A registered
# license is always "supporter" or "believer" today; asserting the tier (rather
# than mere signature validity) keeps a future free-tier license from unlocking
# tier-gated features.
PLUS_SUPPORTER_TIERS = frozenset({"supporter", "believer"})


def require_supporter_tier(license_data: Dict[str, Any]) -> None:
    """
    Assert a verified license is at least the "supporter" tier.

    Call directly after :func:`get_plus_factory` on endpoints that need a paid
    tier. Raises 403 with a human message otherwise.
    """
    from app.core.config import JOURNIV_PLUS_DOC_URL

    tier = str(license_data.get("tier") or "").strip().lower()
    if tier not in PLUS_SUPPORTER_TIERS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error": "plus_tier_required",
                "message": "This feature requires a Journiv Plus Supporter licence or higher.",
                "upgrade_url": JOURNIV_PLUS_DOC_URL,
            },
        )


async def get_current_admin_user(
    current_user: Annotated[User, Depends(get_current_user)]
) -> User:
    """
    Dependency to verify that the current user is an admin.
    Raises HTTPException with status 403 if user is not an admin.

    Usage:
        @router.get("/admin/users")
        async def list_users(admin: Annotated[User, Depends(get_current_admin_user)]):
            # Only admins can access this endpoint
            ...
    """
    if current_user.role != UserRole.ADMIN:
        logger.warning(
            "Non-admin user attempted to access admin endpoint",
            extra={"user_id": str(current_user.id), "user_email": current_user.email}
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required"
        )

    return current_user
