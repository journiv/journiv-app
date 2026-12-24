"""Refresh tokens bound to a user's token version and client.

Every refresh token carries two claims besides the standard ones:

- ``tv``: the user's ``token_version`` when the token was issued.
  ``/auth/refresh`` rejects a token whose ``tv`` differs, so raising the
  version (password change, "Sign out all devices") revokes every refresh
  token at once. Tokens issued before the claim existed count as version 0.
- ``cid``: the client that asked for it (``legacy``, ``pwa`` or ``mobile``),
  when known. A ``mobile`` token is never accepted from the cookie.
"""

import uuid
from datetime import timedelta
from typing import Any, Optional

from app.core.auth_cookies import AuthClient
from app.core.config import settings
from app.core.security import create_refresh_token

TOKEN_VERSION_CLAIM = "tv"
CLIENT_CLAIM = "cid"


def refresh_token_ttl_days(client: Optional[AuthClient]) -> int:
    """Refresh-token lifetime in days for this client."""
    if client == "mobile":
        return settings.mobile_refresh_token_expire_days
    return settings.refresh_token_expire_days


def issue_refresh_token(
    user_id: uuid.UUID, token_version: int, client: Optional[AuthClient]
) -> str:
    """Create a refresh token for this user, version and client."""
    claims: dict[str, Any] = {
        "sub": str(user_id),
        TOKEN_VERSION_CLAIM: token_version,
    }
    if client is not None:
        claims[CLIENT_CLAIM] = client
    return create_refresh_token(
        data=claims,
        expires_delta=timedelta(days=refresh_token_ttl_days(client)),
    )


def token_version_matches(payload: dict[str, Any], token_version: int) -> bool:
    """Whether a decoded refresh token is still current for the user."""
    claimed = payload.get(TOKEN_VERSION_CLAIM, 0)
    # bool is an int subclass; a token never carries one legitimately.
    if isinstance(claimed, bool) or not isinstance(claimed, int):
        return False
    return claimed == token_version
