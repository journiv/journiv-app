"""
Authentication endpoints.
"""

from typing import Annotated, Optional

from fastapi import (
    APIRouter,
    Body,
    Depends,
    Header,
    HTTPException,
    Request,
    Response,
    status,
)
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jwt import PyJWTError
from sqlmodel import Session

from app.api.dependencies import (
    get_current_user,
    get_current_user_optional,
    invalidate_request_auth_cache,
)
from app.core.auth_cookies import (
    AUTH_CLIENT_HEADER,
    REFRESH_COOKIE_NAME,
    AuthClient,
    clear_refresh_cookie,
    deliver_refresh_token,
    set_refresh_cookie,
)
from app.core.auth_tokens import (
    CLIENT_CLAIM,
    issue_refresh_token,
    token_version_matches,
)
from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import InvalidCredentialsError, UnauthorizedError
from app.core.logging_config import log_error, log_user_action, log_warning
from app.core.rate_limiting import auth_rate_limit
from app.core.security import create_access_token, verify_token
from app.models.user import User
from app.schemas.auth import (
    LoginResponse,
    PasswordChangeRequest,
    Token,
    TokenRefresh,
    UserLogin,
)
from app.schemas.user import UserCreate, UserResponse
from app.services.user_service import UserService

router = APIRouter(prefix="/auth", tags=["authentication"])
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/token")


def _credentials_error(detail: str = "Could not validate credentials") -> HTTPException:
    return HTTPException(
        status_code=401,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _load_active_user(user_service: UserService, current_user: User) -> User:
    """The current user's row from this request's session (see change_password)."""
    user = user_service.get_user_by_id(str(current_user.id))
    if user is None:
        raise _credentials_error()
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="User account is inactive"
        )
    return user


def _login_user_payload(user: User, user_service: UserService) -> dict:
    """The `user` object returned by /login and /change-password."""
    # Use the enum value (e.g., "user" or "admin") instead of str() which gives "UserRole.USER"
    role_value = user.role.value if hasattr(user.role, "value") else user.role
    return {
        "id": str(user.id),
        "email": user.email,
        "name": user.name,
        "role": role_value,
        "is_active": user.is_active,
        "time_zone": user_service.get_user_timezone(user.id),
        "created_at": user.created_at.isoformat() if user.created_at else None,
        "updated_at": user.updated_at.isoformat() if user.updated_at else None,
    }


@router.post(
    "/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        400: {"description": "Email already registered or invalid data"},
        429: {"description": "Too many requests"},
        500: {"description": "Internal server error"},
        403: {"description": "Sign up is disabled"},
    },
)
@auth_rate_limit("register")
async def register(
    request: Request,
    user_data: UserCreate,
    session: Annotated[Session, Depends(get_session)],
):
    """
    Register a new user account.

    Creates a new user with email and password. Email must be unique.
    """
    try:
        user_service = UserService(session)

        # Check if this is the first user (bootstrap override)
        is_first = user_service.is_first_user()

        # Block password signup if OIDC-only mode is enabled (unless first user)
        if not is_first and settings.oidc_only:
            log_warning(
                "Password signup rejected because OIDC-only mode is enabled",
                user_email=user_data.email,
            )
            raise HTTPException(
                status_code=403,
                detail="Password registration is disabled. Please sign in with OIDC.",
            )

        # Block signup if disabled (unless this is the first user)
        if not is_first and user_service.is_signup_disabled():
            log_warning(
                "Email signup rejected because signup is disabled",
                user_email=user_data.email,
            )
            raise HTTPException(status_code=403, detail="Sign up is disabled")

        # Check if user already exists
        existing_user = user_service.get_user_by_email(user_data.email)
        if existing_user:
            raise HTTPException(status_code=400, detail="Email already registered")

        # Create new user (first user becomes admin automatically)
        user = user_service.create_user(user_data)
        log_user_action(
            user.email,
            "registered",
            request_id=getattr(request.state, "request_id", None),
        )

        # Get timezone from settings
        timezone = user_service.get_user_timezone(user.id)

        # Password-registered users are never OIDC users
        user_dict = user.model_dump(mode="json")
        user_dict["time_zone"] = timezone
        user_dict["is_oidc_user"] = False

        return UserResponse.model_validate(user_dict)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    except Exception as e:
        log_error(
            e,
            request_id=getattr(request.state, "request_id", None),
            user_email=user_data.email,
        )
        raise HTTPException(
            status_code=500, detail="An error occurred during registration"
        ) from None


@router.post(
    "/login",
    response_model=LoginResponse,
    response_model_exclude_none=True,
    responses={
        401: {"description": "Incorrect email or password"},
        429: {"description": "Too many requests"},
        500: {"description": "Internal server error"},
    },
)
@auth_rate_limit("login")
async def login(
    request: Request,
    response: Response,
    user_data: UserLogin,
    session: Annotated[Session, Depends(get_session)],
    client: Annotated[AuthClient, Header(alias=AUTH_CLIENT_HEADER)] = "legacy",
):
    """
    Login with email and password.

    Returns an access token and user information. Legacy clients also receive
    the refresh token in the response body; the PWA receives it only as an
    HttpOnly cookie.
    """
    try:
        user_service = UserService(session)

        # Authenticate user
        try:
            user = user_service.authenticate_user(user_data.email, user_data.password)
        except InvalidCredentialsError:
            raise HTTPException(
                status_code=401,
                detail="Incorrect email or password",
                headers={"WWW-Authenticate": "Bearer"},
            ) from None
        except UnauthorizedError:
            raise HTTPException(
                status_code=401,
                detail="User account is inactive",
                headers={"WWW-Authenticate": "Bearer"},
            ) from None

        # Create tokens
        access_token = create_access_token(data={"sub": str(user.id)})
        refresh_token = issue_refresh_token(user.id, user.token_version, client)

        response_refresh_token = deliver_refresh_token(response, refresh_token, client)

        user_dict = _login_user_payload(user, user_service)

        log_user_action(
            user.email,
            "logged in",
            request_id=getattr(request.state, "request_id", None),
        )
        return LoginResponse(
            access_token=access_token,
            refresh_token=response_refresh_token,
            token_type="bearer",
            user=user_dict,
        )
    except HTTPException:
        raise
    except Exception as e:
        log_error(
            e,
            request_id=getattr(request.state, "request_id", None),
            user_email=user_data.email,
        )
        raise HTTPException(
            status_code=500, detail="An error occurred during login"
        ) from None


@router.post(
    "/refresh",
    response_model=Token,
    responses={
        401: {"description": "Invalid or expired refresh token"},
        500: {"description": "Internal server error"},
    },
)
async def refresh_token(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_session)],
    body: Annotated[Optional[TokenRefresh], Body()] = None,
):
    """
    Refresh access token using refresh token.

    Returns a new access token only. The refresh token is NOT rotated - client should continue
    using the same refresh token until it expires. This ensures
    users must re-login periodically, improving security for self-hosted deployments.

    Accepts the refresh token either in the request body (the /legacy/
    Flutter client and the mobile app) or via the journiv_refresh HttpOnly
    cookie (the React PWA). Only a cookie-supplied token is written back to
    the cookie, so its Max-Age slides; a body token never becomes a cookie.
    The JWT's own exp claim is unchanged and still governs the session.

    Rejected with 401: an inactive user, a token issued before the user's
    last password change or "Sign out all devices" (`tv` claim), and a
    mobile token presented as a cookie.

    The client should:
    1. Keep using the same refresh token
    2. Use the new access token for API requests
    3. Re-login when the refresh token expires
    """
    # An empty body token counts as none, so it can't skip the cookie checks
    body_token = (body.refresh_token or None) if body else None
    from_cookie = body_token is None
    supplied = request.cookies.get(REFRESH_COOKIE_NAME) if from_cookie else body_token
    if not supplied:
        raise _credentials_error()
    try:
        # Verify refresh token
        payload = verify_token(supplied, "refresh")
        user_id = payload.get("sub")

        # Validate claim type
        if not isinstance(user_id, str) or not user_id:
            raise _credentials_error()

        # Get user
        user_service = UserService(session)
        user = user_service.get_user_by_id(user_id)
        if not user:
            raise _credentials_error()
        if not user.is_active:
            raise _credentials_error("User account is inactive")
        if not token_version_matches(payload, user.token_version):
            raise _credentials_error()
        if from_cookie and payload.get(CLIENT_CLAIM) == "mobile":
            # The app keeps its token in native storage; a mobile token in a
            # browser cookie was planted or leaked.
            raise _credentials_error()

        # Create new access token only (do not rotate refresh token)
        access_token = create_access_token(data={"sub": str(user.id)})
        if from_cookie:
            set_refresh_cookie(response, supplied)

        log_user_action(user.email, "refreshed access token", request_id=None)
        return Token(
            access_token=access_token,
            token_type="bearer",
            # refresh_token is intentionally omitted - client keeps using the same one
        )

    except HTTPException:
        raise
    except PyJWTError as e:
        log_error(e, request_id=None)
        raise _credentials_error() from None
    except Exception as e:
        log_error(e, request_id=None)
        raise _credentials_error() from None


@router.post(
    "/change-password",
    response_model=LoginResponse,
    response_model_exclude_none=True,
    responses={
        400: {"description": "Current password is incorrect, or the account uses OIDC"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        429: {"description": "Too many requests"},
        500: {"description": "Internal server error"},
    },
)
@auth_rate_limit("login")
async def change_password(
    request: Request,
    response: Response,
    body: PasswordChangeRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    client: Annotated[AuthClient, Header(alias=AUTH_CLIENT_HEADER)] = "legacy",
):
    """
    Change your own password and stay signed in on this device.

    Every refresh token issued before the change stops working, so other
    devices are signed out within one access-token lifetime. This request
    gets new tokens, delivered like /login: the PWA as an HttpOnly cookie,
    other clients in the response body.
    """
    user_service = UserService(session)
    # current_user can be a detached snapshot from the Redis user cache: it
    # can't be written through this session, and its password hash may be
    # up to a minute old. Check and change the stored row.
    user = _load_active_user(user_service, current_user)
    try:
        token_version = user_service.change_own_password(
            user, body.current_password, body.new_password
        )
        session.commit()
    except (ValueError, InvalidCredentialsError) as e:
        session.rollback()
        log_user_action(
            current_user.email, f"Password change failed: {e}", request_id=None
        )
        raise HTTPException(status_code=400, detail=str(e)) from None
    except Exception as e:
        session.rollback()
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(
            status_code=500, detail="An error occurred while changing the password"
        ) from None

    invalidate_request_auth_cache(request)
    access_token = create_access_token(data={"sub": str(user.id)})
    refresh_token = issue_refresh_token(user.id, token_version, client)
    response_refresh_token = deliver_refresh_token(response, refresh_token, client)

    log_user_action(user.email, "changed password", request_id=None)
    return LoginResponse(
        access_token=access_token,
        refresh_token=response_refresh_token,
        token_type="bearer",
        user=_login_user_payload(user, user_service),
    )


@router.post(
    "/revoke-all",
    status_code=status.HTTP_200_OK,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        500: {"description": "Internal server error"},
    },
)
async def revoke_all_sessions(
    request: Request,
    response: Response,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """
    Sign out all devices, this one included.

    Every refresh token the user holds stops working at once. Access tokens
    already issued stay valid until they expire (at most
    ACCESS_TOKEN_EXPIRE_MINUTES), as with a password change.
    """
    user_service = UserService(session)
    user = _load_active_user(user_service, current_user)
    try:
        user_service.bump_token_version(user)
        session.commit()
    except Exception as e:
        session.rollback()
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(
            status_code=500, detail="An error occurred while signing out devices"
        ) from None

    invalidate_request_auth_cache(request)
    clear_refresh_cookie(response)
    log_user_action(user.email, "signed out all devices", request_id=None)
    return {
        "message": "Signed out on all devices",
        "detail": "Sign in again on each device you want to keep using",
    }


@router.post(
    "/token",
    response_model=Token,
    response_model_exclude_none=True,
    responses={
        401: {"description": "Incorrect email or password"},
        429: {"description": "Too many requests"},
        500: {"description": "Internal server error"},
    },
)
@auth_rate_limit("login")
async def login_for_access_token(
    request: Request,
    response: Response,
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
    session: Annotated[Session, Depends(get_session)],
    client: Annotated[AuthClient, Header(alias=AUTH_CLIENT_HEADER)] = "legacy",
):
    """
    OAuth2 compatible login endpoint for Swagger UI.

    Use email in username field. Legacy clients receive access and refresh
    tokens; browser clients can select the PWA cookie contract.
    """
    try:
        user_service = UserService(session)

        # Authenticate user (OAuth2 uses 'username' field for email)
        try:
            user = user_service.authenticate_user(
                form_data.username, form_data.password
            )
        except InvalidCredentialsError:
            raise HTTPException(
                status_code=401,
                detail="Incorrect email or password",
                headers={"WWW-Authenticate": "Bearer"},
            ) from None
        except UnauthorizedError:
            raise HTTPException(
                status_code=401,
                detail="User account is inactive",
                headers={"WWW-Authenticate": "Bearer"},
            ) from None

        # Create tokens
        access_token = create_access_token(data={"sub": str(user.id)})
        refresh_token = issue_refresh_token(user.id, user.token_version, client)

        response_refresh_token = deliver_refresh_token(response, refresh_token, client)

        log_user_action(user.email, "logged in via OAuth2", request_id=None)
        return Token(
            access_token=access_token,
            refresh_token=response_refresh_token,
            token_type="bearer",
        )
    except HTTPException:
        raise
    except Exception as e:
        log_error(e, request_id=None, user_email=form_data.username)
        raise HTTPException(
            status_code=500, detail="An error occurred during login"
        ) from None


@router.post(
    "/logout",
    status_code=status.HTTP_200_OK,
    responses={
        500: {"description": "Internal server error"},
    },
)
async def logout(
    request: Request,
    response: Response,
    current_user: Annotated[Optional[User], Depends(get_current_user_optional)],
):
    """
    Logout user. Tokens are stateless and don't need revocation.

    Invariant: the only backend effect of this endpoint is to clear the
    refresh cookie, idempotently. It never mutates a user, a session
    record, a token store, or anything else, and behaves identically on
    the first call and the tenth. Authentication is used only to decide
    whether the action can be attributed in the audit log — it is
    deliberately callable with an expired, missing, or absent access
    token, which is exactly the situation after an offline logout retry
    or any 15-minute access-token expiry. If a future change gives this
    endpoint any other effect, it must stop being callable unauthenticated.

    Client should discard both access and refresh tokens after logout.
    """
    try:
        clear_refresh_cookie(response)
        if current_user is not None:
            log_user_action(current_user.email, "logged out", request_id=None)
        return {
            "message": "Successfully logged out",
            "detail": "Your session has been terminated",
        }
    except Exception as e:
        log_error(
            e, request_id=None, user_email=current_user.email if current_user else None
        )
        raise HTTPException(
            status_code=500, detail="An error occurred during logout"
        ) from None
