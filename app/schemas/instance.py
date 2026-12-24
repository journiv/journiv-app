from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field


class PlusCapability(BaseModel):
    """
    Public, non-sensitive summary of this instance's Journiv Plus capability.

    Lets the frontend gate Plus-only surfaces (e.g. tag analytics) without
    probing a protected endpoint and interpreting its error codes. Contains
    only capability flags — never install_id, registered email, expiry or the
    signed license blob (those stay on the admin-only /instance/license/info).
    """

    available: bool  # Plus code is deployable here (binary loaded, or proxy configured)
    tier: str  # "member" (unlicensed / invalid), "supporter" or "believer"
    upgrade_url: str  # Where to learn about / buy Journiv Plus


class SharingConfig(BaseModel):
    """Shared journals on this instance."""

    # False when SHARING_ENABLED=false: no user search or new invitations.
    enabled: bool
    # The Plus extras (co-owners, activity log): "active", "grace",
    # "expired" or "unavailable". Basic sharing never depends on it.
    plus_extras: str
    grace_until: Optional[datetime] = None
    # Why the extras are not active: "no_plus", "plus_unreachable" (the
    # Plus sidecar did not answer), "plus_outdated", "no_license",
    # "invalid_license", "tier" or "expired".
    reason: Optional[str] = None


class InstanceConfigResponse(BaseModel):
    """Public instance configuration safe for frontend consumption."""

    import_export_max_file_size_mb: int
    max_file_size_mb: int
    allowed_media_types: Optional[List[str]] = None
    allowed_file_extensions: Optional[List[str]] = None
    disable_signup: bool
    immich_base_url: Optional[str] = None
    # Never the path itself — only whether the admin has mounted a sync root.
    markdown_sync_available: bool = False
    oidc_enabled: bool  # Whether OIDC authentication is available
    oidc_only: bool  # Whether OIDC is the only allowed authentication method
    plus: PlusCapability
    # Optional so clients handle servers from before shared journals.
    sharing: Optional[SharingConfig] = None
    # MapLibre style URL the Atlas frontend loads directly from the map provider
    # (light, and an optional dark variant). Configurable for self-hosted tiles.
    map_style_url: str
    map_style_url_dark: Optional[str] = None
    # The server's version (also public on /health), so clients that are
    # updated separately (the mobile app) can explain a version mismatch.
    # Optional in the schema because clients must handle servers that
    # predate it; this server always sends it.
    server_version: Optional[str] = None
    # Protocol features this server supports. Clients gate new behaviour on
    # these strings, never on the version number, and treat a missing list as
    # empty (an older server). Only ever add strings; a string, once listed,
    # keeps its meaning.
    capabilities: List[str] = Field(default_factory=list)
    # Scheme, host and port of the OIDC redirect URI, when OIDC is enabled.
    # The mobile app starts OIDC sign-in on this origin so the state cookie
    # is set on the host that receives the callback.
    oidc_origin: Optional[str] = None
