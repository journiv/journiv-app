"""
Instance configuration endpoints.
"""
from typing import Annotated, Final, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends
from sqlmodel import Session

from app.core.access import get_plus_extras_entitlement
from app.core.config import settings
from app.core.database import get_session
from app.core.plus_capability import get_plus_capability
from app.schemas.instance import InstanceConfigResponse, SharingConfig

router = APIRouter(prefix="/instance", tags=["instance"])

# See InstanceConfigResponse.capabilities. Reserved for a later release:
# "vault_v1" (vault journals).
CAPABILITIES: Final[tuple[str, ...]] = (
    "mobile_auth_v1",  # X-Journiv-Client: mobile, token versions, change-password, revoke-all
    "mobile_oidc_v1",  # client=mobile + app PKCE on /auth/oidc/login and /exchange
    "mobile_cors_v1",  # CORS for the app's WebView origins
    "idempotent_writes_v1",  # Idempotency-Key on POST /moments
    # Shared journals; clients send X-Journiv-Features: sharing_v1 to see them
    "sharing_v1",
)


def _sharing(session: Session) -> SharingConfig:
    extras = get_plus_extras_entitlement(session)
    return SharingConfig(
        enabled=settings.sharing_enabled,
        plus_extras=extras.state.value,
        grace_until=extras.grace_until,
        reason=extras.reason,
    )


def _oidc_origin() -> Optional[str]:
    if not settings.oidc_enabled or not settings.oidc_redirect_uri:
        return None
    # A malformed URI must not break this public endpoint.
    try:
        parts = urlsplit(settings.oidc_redirect_uri)
        host = parts.hostname
        port = f":{parts.port}" if parts.port else ""
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    # Never echo any user:password@ from the configured URI.
    if ":" in host:
        host = f"[{host}]"
    return f"{parts.scheme}://{host}{port}"


@router.get(
    "/config",
    response_model=InstanceConfigResponse,
    summary="Get public instance configuration",
    responses={
        200: {"description": "Instance configuration retrieved successfully"},
        500: {"description": "Internal server error"},
    }
)
async def get_instance_config(
    session: Annotated[Session, Depends(get_session)],
) -> InstanceConfigResponse:
    """
    Get public instance configuration.

    Returns non-sensitive instance configuration settings for the frontend,
    including import/export file size limits, signup status, and this
    instance's Journiv Plus capability (see ``PlusCapability``).
    """
    return InstanceConfigResponse(
        import_export_max_file_size_mb=settings.import_export_max_file_size_mb,
        max_file_size_mb=settings.max_file_size_mb,
        allowed_media_types=settings.allowed_media_types,
        allowed_file_extensions=settings.allowed_file_extensions,
        disable_signup=settings.disable_signup,
        immich_base_url=settings.immich_base_url,
        markdown_sync_available=settings.sync_root is not None,
        oidc_enabled=settings.oidc_enabled,
        oidc_only=settings.oidc_only,
        plus=get_plus_capability(session),
        sharing=_sharing(session),
        map_style_url=settings.map_style_url,
        map_style_url_dark=settings.map_style_url_dark,
        server_version=settings.app_version,
        capabilities=list(CAPABILITIES),
        oidc_origin=_oidc_origin(),
    )
