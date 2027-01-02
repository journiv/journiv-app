"""
Immich integration provider.

This module implements the Immich-specific logic for connecting, listing assets,
and syncing photo/video metadata.

API Documentation: https://api.immich.app/introduction
"""
import asyncio
import threading
import time
from datetime import datetime, timedelta, timezone
from inspect import isawaitable
from typing import Any, Dict, List, Optional, Union
from urllib.parse import urlencode

import httpx
from sqlmodel import Session
from sqlmodel.ext.asyncio.session import AsyncSession

from app.core.config import settings
from app.core.encryption import decrypt_token
from app.core.http_client import LoopClients, aclose_loop_client, loop_scoped_client
from app.core.logging_config import log_error, log_info, log_warning
from app.core.media_signing import build_signed_query
from app.core.scoped_cache import ScopedCache
from app.core.time_utils import utc_now
from app.integrations.schemas import IntegrationAssetResponse
from app.models.integration import AssetType, Integration, IntegrationProvider
from app.models.user import User

# Immich API endpoints
IMMICH_API_USER_ME = "/api/users/me"
IMMICH_API_SEARCH_METADATA = "/api/search/metadata"  # Search assets with pagination
IMMICH_API_ASSET_THUMBNAIL = "/api/assets/{asset_id}/thumbnail"
IMMICH_API_PEOPLE = "/api/people"
IMMICH_API_PERSON = "/api/people/{person_id}"
IMMICH_API_PERSON_THUMBNAIL = "/api/people/{person_id}/thumbnail"
IMMICH_API_FACES = "/api/faces"
IMMICH_API_ALBUMS = "/api/albums"
IMMICH_API_ALBUM_ASSETS = "/api/albums/{album_id}/assets"

_clients: LoopClients = {}
_clients_guard = threading.Lock()
IMMICH_SEARCH_PEOPLE_WARNING_THRESHOLD = 1000
IMMICH_LIVE_PHOTO_PARENT_CACHE_TTL_SECONDS = 86400
IMMICH_LIVE_PHOTO_SEARCH_WINDOW_SECONDS = 60
IMMICH_LIVE_PHOTO_SEARCH_MAX_PAGES = 10


def _create_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        verify=True,
        timeout=httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0),
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        transport=httpx.AsyncHTTPTransport(retries=2),
    )


def _get_client() -> httpx.AsyncClient:
    """Reuse one client per running event loop to avoid connection churn.

    Never shared across loops: the Celery worker runs integration tasks through
    a fresh `asyncio.run()` loop and import jobs on a long-lived loop thread,
    and keep-alive connections opened on one loop raise "Event loop is closed"
    when reused on another. See `loop_scoped_client`.
    """
    return loop_scoped_client(_clients, _clients_guard, _create_client)


async def close_client() -> None:
    """Close this event loop's client. Call before a short-lived loop ends."""
    await aclose_loop_client(_clients, _clients_guard)


async def connect(
    session: Session | AsyncSession,
    user: User,
    base_url: str,
    credentials: Dict[str, Any]
) -> str:
    """
    Connect to Immich and validate the user's API key.

    Steps:
        1. Extract api_key from credentials
        2. Call GET /api/users/me with x-api-key header
        3. Validate response and extract user ID
        4. Return external_user_id for storage
    """
    api_key = credentials.get("api_key")
    if not api_key:
        raise ValueError("Missing required credential: api_key")

    if not base_url.startswith(("http://", "https://")):
        raise ValueError("Base URL must start with http:// or https://")


    # Validate API key by calling Immich's /api/user/me endpoint
    try:
        client = _get_client()
        response = await client.get(
            f"{base_url}{IMMICH_API_USER_ME}",
            headers={"x-api-key": api_key},
        )

        response.raise_for_status()

        user_data = response.json()

        # Extract user ID from response
        external_user_id = user_data.get("id")
        if not external_user_id:
            raise ValueError("Immich API response missing 'id' field")

        log_info(
            f"Successfully connected to Immich for user {user.id}, "
            f"external_user_id: {external_user_id}"
        )

        return str(external_user_id)

    except httpx.HTTPStatusError as e:
        if e.response.status_code in (401, 403):
            log_warning(e, f"Invalid Immich API key for user {user.id}: {e}")
            raise ValueError(
                "Invalid Immich API key. Please check your key and try again."
            ) from None
        else:
            log_error(e, message=f"Immich API error for user {user.id}: {e}")
            raise ValueError(f"Immich API error: {e.response.status_code}") from None

    except httpx.TimeoutException as e:
        log_error(e, message=f"Timeout connecting to Immich at {base_url}")
        raise ValueError("Connection to Immich timed out. Please check the URL and try again.") from None

    except httpx.RequestError as e:
        log_error(e, message=f"Failed to connect to Immich at {base_url}: {e}")
        raise ValueError(f"Could not connect to Immich server at {base_url}. Please check the URL.") from None


async def list_assets(
    session: Session | AsyncSession,
    user: User,
    integration: Integration,
    page: int = 1,
    limit: int = 50,
    force_refresh: bool = False,
    taken_after: Optional[datetime] = None,
    taken_before: Optional[datetime] = None,
) -> list[IntegrationAssetResponse]:
    """
    List Immich assets (photos/videos) for the user.

    Strategy:
        - If taken_after or taken_before is given: fetch live from Immich with
          the requested date range and bypass the unfiltered asset cache
        - If force_refresh=True: fetch live from Immich
        - Otherwise: return cached data from ScopedCache
        - If cache is empty: fetch live
    """
    if not integration.is_active:
        raise ValueError(f"Integration {integration.id} is not active")

    if taken_after is not None and taken_before is not None:
        after_utc = _to_utc(taken_after)
        before_utc = _to_utc(taken_before)
        if after_utc > before_utc:
            raise ValueError("taken_after must not be after taken_before")

    has_date_filter = taken_after is not None or taken_before is not None

    # If not forcing refresh or filtering by date, try cache first
    if not force_refresh and not has_date_filter:
        cache = _get_cache()
        cached_data = cache.get(scope_id=str(user.id), cache_type="assets")
        if cached_data:
            assets_data = cached_data.get("items", [])
            start = (page - 1) * limit
            end = start + limit
            if len(assets_data) >= end:
                log_info(f"Returning cached Immich assets for user {user.id} (page {page}, limit {limit})")
                live_photo_parents = _build_live_photo_parent_map(assets_data)
                return [
                    _normalize_immich_asset(
                        asset,
                        integration.provider,
                        str(user.id),
                        thumb_asset_id=live_photo_parents.get(asset.get("id", "")),
                    )
                    for asset in assets_data[start:end]
                ]

    # Fetch live from Immich using search metadata endpoint
    log_info(f"Fetching live Immich assets for user {user.id} (page {page}, limit {limit})")

    api_key = decrypt_token(integration.access_token_encrypted)

    payload: Dict[str, Any] = {
        "page": page,
        "size": limit,
        "order": "desc",
    }
    if taken_after is not None:
        payload["takenAfter"] = _format_immich_utc(taken_after)
    if taken_before is not None:
        payload["takenBefore"] = _format_immich_utc(taken_before)

    try:
        client = _get_client()
        response = await client.post(
            f"{integration.base_url}{IMMICH_API_SEARCH_METADATA}",
            headers={
                "x-api-key": api_key,
                "Content-Type": "application/json"
            },
            json=payload,
        )
        response.raise_for_status()
        search_response = response.json()

        # Extract assets from search response
        assets_result = search_response.get("assets", {})
        assets_data = assets_result.get("items", [])
        total = assets_result.get("total", len(assets_data))
        count = assets_result.get("count", len(assets_data))

        log_info(f"Immich search returned {count} assets (total: {total})")

        # Normalize and optionally cache
        live_photo_parents = _build_live_photo_parent_map(assets_data)
        normalized_assets = []
        for asset_data in assets_data:
            normalized = _normalize_immich_asset(
                asset_data,
                integration.provider,
                str(user.id),
                thumb_asset_id=live_photo_parents.get(asset_data.get("id", "")),
            )
            normalized_assets.append(normalized)

        # Do NOT write to the cache here: this is a single page, and
        # _save_to_cache replaces the whole cached list. Only sync() (which
        # fetches a full page-1 batch up to the cache limit) may write the
        # cache; otherwise "page 1 (cached) -> page 2 (live) -> page 1"
        # would return page 2's items for page 1.
        log_info(f"Fetched {len(normalized_assets)} live Immich assets for user {user.id}")
        return normalized_assets

    except httpx.HTTPStatusError as e:
        if e.response.status_code in (401, 403):
            log_warning(e, f"Invalid Immich API key for user {user.id}: {e}")
            raise ValueError("Immich API key is no longer valid. Please reconnect.") from None
        else:
            log_error(e, message=f"Immich API error for user {user.id}: {e}")
            raise

    except Exception as e:
        log_error(e, message=f"Failed to fetch Immich assets for user {user.id}: {e}")
        raise


async def sync(
    session: Session | AsyncSession,
    user: User,
    integration: Integration
) -> None:
    """
    Background sync task to cache Immich asset metadata.

    This function runs periodically (e.g., every 6 hours) to keep the local
    cache up to date with the user's Immich library.

    Strategy:
        1. Fetch recent assets from Immich (up to INTEGRATION_CACHE_LIMIT)
        2. Store in ScopedCache
        3. Prune old entries from ScopedCache according to INTEGRATION_CACHE_LIMIT
        4. Update integration.last_synced_at on success
        5. Update integration.last_error on failure
    """
    if not integration.is_active:
        log_info(f"Skipping sync for inactive integration {integration.id}")
        return

    log_info(f"Starting Immich sync for user {user.id}, integration {integration.id}")

    try:
        api_key = decrypt_token(integration.access_token_encrypted)
        cache_limit = settings.integration_cache_limit

        # Fetch recent assets from Immich using search metadata endpoint
        client = _get_client()
        response = await client.post(
            f"{integration.base_url}{IMMICH_API_SEARCH_METADATA}",
            headers={
                "x-api-key": api_key,
                "Content-Type": "application/json"
            },
            json={
                "page": 1,
                "size": cache_limit,
                "order": "desc",
            },
        )
        response.raise_for_status()
        search_response = response.json()

        # Extract assets from search response
        assets_result = search_response.get("assets", {})
        assets_data = assets_result.get("items", [])
        log_info(f"Fetched {len(assets_data)} assets from Immich for sync")

        # Save to cache
        if assets_data:
            _save_to_cache(str(user.id), assets_data)

        # Update sync timestamp
        integration.last_synced_at = utc_now()
        integration.last_error = None
        integration.last_error_at = None
        session.add(integration)
        await _commit_session(session)

        log_info(f"Successfully synced Immich for user {user.id}, cached {len(assets_data)} assets")

    except Exception as e:
        log_error(e, message=f"Failed to sync Immich for user {user.id}: {e}")
        # Update error tracking
        integration.last_error = str(e)[:500]  # Truncate to avoid DB errors
        integration.last_error_at = utc_now()
        session.add(integration)
        await _commit_session(session)
        raise


async def ensure_album_exists(
    base_url: str,
    api_key: str,
    album_name: str = "Journiv"
) -> Optional[str]:
    """
    Ensure an album with the given name exists.

    Returns:
        str: The album ID, or None if creation failed.
    """
    # Check if album exists
    album_id = await get_album_id_by_name(base_url, api_key, album_name)
    if album_id:
        log_info(f"Found existing Immich album '{album_name}': {album_id}")
        return album_id

    # Create if not exists
    log_info(f"Creating Immich album '{album_name}'")
    try:
        album_id = await create_album(base_url, api_key, album_name)
        log_info(f"Created Immich album '{album_name}': {album_id}")
        return album_id
    except ValueError as e:
        log_error(e, message=f"Failed to create Immich album '{album_name}': {e}")
        # If creation fails mainly due to concurrency (created just now), try finding it again
        return await get_album_id_by_name(base_url, api_key, album_name)


async def get_album_id_by_name(
    base_url: str,
    api_key: str,
    album_name: str
) -> Optional[str]:
    """Find an album ID by name."""
    try:
        async with httpx.AsyncClient(verify=True) as client:
            response = await client.get(
                f"{base_url}{IMMICH_API_ALBUMS}",
                headers={"x-api-key": api_key},
                timeout=30.0
            )
            response.raise_for_status()
            albums = response.json()

            # Find album with matching name
            for album in albums:
                if album.get("albumName") == album_name:
                    return album.get("id")

            return None
    except Exception as e:
        log_warning(e, f"Failed to list Immich albums: {e}")
        return None


async def create_album(
    base_url: str,
    api_key: str,
    album_name: str
) -> str:
    """Create a new album with description."""
    try:
        async with httpx.AsyncClient(verify=True) as client:
            response = await client.post(
                f"{base_url}{IMMICH_API_ALBUMS}",
                headers={
                    "x-api-key": api_key,
                    "Content-Type": "application/json"
                },
                json={
                    "albumName": album_name,
                    "description": "Photos and Videos linked to Journiv journal entries"
                },
                timeout=30.0
            )
            response.raise_for_status()
            data = response.json()
            return data.get("id")
    except Exception as e:
        log_error(e, message=f"Failed to create album: {e}")
        raise ValueError(f"Failed to create album: {e}") from None


async def add_assets_to_album(
    base_url: str,
    api_key: str,
    album_id: str,
    asset_ids: List[str]
) -> None:
    """Add assets to an album."""
    if not asset_ids:
        return

    try:
        url = f"{base_url}{IMMICH_API_ALBUM_ASSETS.format(album_id=album_id)}"
        async with httpx.AsyncClient(verify=True) as client:
            response = await client.put(
                url,
                headers={
                    "x-api-key": api_key,
                    "Content-Type": "application/json"
                },
                json={"ids": asset_ids},
                timeout=30.0
            )
            response.raise_for_status()
            log_info(f"Added {len(asset_ids)} assets to Immich album {album_id}")

    except Exception as e:
        log_error(e, message=f"Failed to add assets to Immich album {album_id}: {e}")
        raise


async def remove_assets_from_album(
    base_url: str,
    api_key: str,
    album_id: str,
    asset_ids: List[str]
) -> None:
    """Remove assets from an album."""
    if not asset_ids:
        return

    try:
        url = f"{base_url}{IMMICH_API_ALBUM_ASSETS.format(album_id=album_id)}"

        async with httpx.AsyncClient(verify=True) as client:
            response = await client.request(
                "DELETE",
                url,
                headers={
                    "x-api-key": api_key,
                    "Content-Type": "application/json"
                },
                json={"ids": asset_ids},
                timeout=30.0
            )
            response.raise_for_status()
            log_info(f"Removed {len(asset_ids)} assets from Immich album {album_id}")

    except Exception as e:
        log_error(e, message=f"Failed to remove assets from Immich album {album_id}: {e}")
        raise


async def _commit_session(session: Session | AsyncSession) -> None:
    result = session.commit()
    if isawaitable(result):
        await result


# Cache instance
_cache: Optional[ScopedCache] = None

def _get_cache() -> ScopedCache:
    """Get or create the cache instance."""
    global _cache
    if _cache is None:
        _cache = ScopedCache(namespace="integrations:immich")
    return _cache


def _save_to_cache(user_id: str, assets_data: List[Dict[str, Any]]) -> None:
    """
    Save assets to ScopedCache.
    """
    try:
        cache = _get_cache()
        # Ensure we only cache up to the limit
        limit = settings.integration_cache_limit
        cache_data = {"items": assets_data[:limit]}

        cache.set(
            scope_id=user_id,
            cache_type="assets",
            value=cache_data,
            ttl_seconds=settings.integration_sync_interval_hours * 3600 * 2  # TTL = 2 sync cycles
        )
    except Exception as e:
        log_warning(e, f"Failed to save Immich assets to cache for user {user_id}: {e}")


def _to_utc(value: datetime) -> datetime:
    """Normalize a naive or aware datetime to UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _format_immich_utc(value: datetime) -> str:
    """Format a datetime as a UTC ISO-8601 string ending in Z for Immich."""
    return _to_utc(value).isoformat().replace("+00:00", "Z")


def _parse_immich_datetime(raw: Optional[str]) -> Optional[datetime]:
    """Parse an Immich ISO-8601 timestamp string into a UTC datetime."""
    if not raw or not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except (ValueError, AttributeError):
        return None


def _build_live_photo_parent_map(assets_data: List[Dict[str, Any]]) -> Dict[str, str]:
    """Map Live Photo companion video asset IDs to their parent photo asset IDs."""
    parent_map: Dict[str, str] = {}
    for item in assets_data:
        if not isinstance(item, dict):
            continue
        parent_id = item.get("id")
        video_id = item.get("livePhotoVideoId")
        if (
            isinstance(parent_id, str)
            and isinstance(video_id, str)
            and parent_id
            and video_id
            and parent_id != video_id
        ):
            parent_map[video_id] = parent_id
    return parent_map


def _normalize_immich_asset(
    asset_data: Dict[str, Any],
    provider: Union[IntegrationProvider, str],
    user_id: str,
    thumb_asset_id: Optional[str] = None,
) -> IntegrationAssetResponse:
    """
    Convert Immich API asset data to normalized IntegrationAssetResponse.

    Modern Immich search response structure:
    {
        "id": "d4bb1e5a-...",
        "type": "IMAGE" | "VIDEO",
        "createdAt": "2025-01-07T09:31:21.821Z",
        "exifInfo": {
            "dateTimeOriginal": "2025-01-07T09:31:21.000Z"
        },
        "originalFileName": "IMG_1234.jpg"  (may not be present in search response)
    }
    """
    asset_id = asset_data.get("id", "unknown")
    asset_type = _map_asset_type(asset_data.get("type", "OTHER"))

    # Title: prefer originalFileName, fall back to ID
    title = asset_data.get("originalFileName") or asset_data.get("originalPath") or f"Asset {asset_id[:8]}"

    # taken_at: prefer localDateTime (user requested for timeline grouping),
    # then exifInfo.dateTimeOriginal, fall back to createdAt
    exif_info = asset_data.get("exifInfo", {})
    taken_at_str = (
        asset_data.get("localDateTime") or
        exif_info.get("dateTimeOriginal") or
        asset_data.get("createdAt")
    )

    # Parse taken_at datetime
    taken_at = None
    if taken_at_str:
        try:
            # Handle Z suffix if present, though localDateTime might not have it
            clean_str = taken_at_str.replace("Z", "+00:00")
            taken_at = datetime.fromisoformat(clean_str)
            if taken_at.tzinfo is None:
                taken_at = taken_at.replace(tzinfo=timezone.utc)
            else:
                taken_at = taken_at.astimezone(timezone.utc)
        except (ValueError, AttributeError) as e:
            log_warning(e, f"Failed to parse taken_at for asset {asset_id}: {taken_at_str}")

    thumb_url = _build_signed_proxy_url(
        provider=provider,
        asset_id=thumb_asset_id or asset_id,
        user_id=user_id,
        variant="thumbnail",
        ttl_seconds=settings.media_thumbnail_signed_url_ttl_seconds,
    )
    # Use video-specific TTL if asset is a video
    original_ttl = (
        settings.media_signed_url_video_ttl_seconds
        if asset_type == AssetType.VIDEO
        else settings.media_signed_url_ttl_seconds
    )

    original_url = _build_signed_proxy_url(
        provider=provider,
        asset_id=asset_id,
        user_id=user_id,
        variant="original",
        ttl_seconds=original_ttl,
    )

    return IntegrationAssetResponse(
        id=asset_id,
        type=asset_type,
        title=title,
        taken_at=taken_at,
        thumb_url=thumb_url,
        original_url=original_url,
    )


class ImmichAssetNotFoundError(Exception):
    """
    Immich confirmed this asset no longer exists: a 404 from both the direct
    asset lookup and the search fallback. The one failure a caller should
    treat as permanent, as opposed to a timeout or 5xx, which does not mean
    the asset is gone.
    """


async def get_asset_info(
    base_url: str,
    api_key: str,
    asset_id: str,
    max_retries: int = 2,
) -> Dict[str, Any]:
    """
    Fetch details for a single asset from Immich.

    Falls back to the search endpoint if the direct lookup 404s (some Immich
    versions or asset states need it). Retries a transient failure (timeout,
    5xx, connection error) with backoff; a 4xx is returned as `{}` at once.
    Either way this returns `{}` rather than raising, since the asset most
    likely still exists and is worth trying again later.

    Raises `ImmichAssetNotFoundError` only when Immich has confirmed, via
    both lookups, that the asset is actually gone.
    """
    client = _get_client()
    headers = {"x-api-key": api_key, "Accept": "application/json"}

    for attempt in range(max_retries + 1):
        try:
            # 1. Try direct endpoint
            response = await client.get(
                f"{base_url}/api/assets/{asset_id}",
                headers=headers,
            )

            if response.status_code == 200:
                return response.json()

            if response.status_code == 404:
                # 2. Fallback to search endpoint
                # Some versions of Immich or some asset states might require search lookup
                search_response = await client.post(
                    f"{base_url}{IMMICH_API_SEARCH_METADATA}",
                    headers=headers,
                    json={"ids": [asset_id]},
                )
                if search_response.status_code == 200:
                    data = search_response.json()
                    items = data.get("assets", {}).get("items", [])
                    if items:
                        return items[0]
                    raise ImmichAssetNotFoundError(asset_id)
                if search_response.status_code == 404:
                    raise ImmichAssetNotFoundError(asset_id)
                search_response.raise_for_status()

            # Raise for other error codes
            response.raise_for_status()

        except ImmichAssetNotFoundError:
            raise
        except httpx.HTTPStatusError as e:
            if e.response.status_code < 500:
                # A 4xx will not change on retry: a bad or under-permissioned
                # key (401/403), or Immich's 400 "Not found or no asset.read
                # access", which cannot tell a missing asset from a missing
                # permission, so it is not treated as confirmed-gone either.
                log_warning(
                    e,
                    f"Immich refused asset info for {asset_id} "
                    f"({e.response.status_code}); not retrying",
                )
                break
            if attempt < max_retries:
                wait_time = 2 ** attempt
                log_warning(
                    f"Retry {attempt + 1}/{max_retries} fetching Immich asset "
                    f"{asset_id} after {wait_time}s (HTTP {e.response.status_code})"
                )
                await asyncio.sleep(wait_time)
                continue
            log_warning(
                e, f"Failed to fetch Immich asset info for {asset_id} after {max_retries + 1} attempts"
            )
        except Exception as e:
            if attempt < max_retries:
                wait_time = 2 ** attempt
                log_warning(
                    f"Retry {attempt + 1}/{max_retries} fetching Immich asset "
                    f"{asset_id} after {wait_time}s ({type(e).__name__})"
                )
                await asyncio.sleep(wait_time)
                continue
            log_warning(
                e, f"Failed to fetch Immich asset info for {asset_id} after {max_retries + 1} attempts"
            )

    return {}


async def list_people(
    base_url: str,
    api_key: str,
    *,
    page: int = 1,
    limit: int = 100,
    search: Optional[str] = None,
    include_hidden: bool = False,
) -> tuple[list[dict[str, Any]], int, bool]:
    """
    Fetch people from Immich.

    Immich supports paginated people listing. Its person search endpoint returns
    a full list on current releases, so search pagination is applied locally.
    """
    client = _get_client()
    headers = {"x-api-key": api_key, "Accept": "application/json"}
    limit = max(1, min(limit, 1000))
    page = max(1, page)

    if search and search.strip():
        response = await client.get(
            f"{base_url}{IMMICH_API_PEOPLE}/search",
            headers=headers,
            params={"name": search.strip(), "withHidden": include_hidden},
        )
        response.raise_for_status()
        data = response.json()
        people = data if isinstance(data, list) else data.get("people", [])
        if len(people) > IMMICH_SEARCH_PEOPLE_WARNING_THRESHOLD:
            log_warning(
                "Immich people search returned "
                f"{len(people)} results without server-side pagination support"
            )
        start = (page - 1) * limit
        page_items = people[start:start + limit]
        return page_items, len(people), start + limit < len(people)

    response = await client.get(
        f"{base_url}{IMMICH_API_PEOPLE}",
        headers=headers,
        params={"page": page, "size": limit, "withHidden": include_hidden},
    )
    response.raise_for_status()
    data = response.json()
    if isinstance(data, list):
        return data, len(data), len(data) == limit
    people = data.get("people", [])
    total = int(data.get("total") or len(people))
    has_more = bool(data.get("hasNextPage")) if "hasNextPage" in data else page * limit < total
    return people, total, has_more


async def get_person(
    base_url: str,
    api_key: str,
    person_id: str,
) -> dict[str, Any]:
    """Fetch a single Immich person."""
    client = _get_client()
    response = await client.get(
        f"{base_url}{IMMICH_API_PERSON.format(person_id=person_id)}",
        headers={"x-api-key": api_key, "Accept": "application/json"},
    )
    response.raise_for_status()
    data = response.json()
    return data if isinstance(data, dict) else {}


async def get_asset_faces(
    base_url: str,
    api_key: str,
    asset_id: str,
) -> list[dict[str, Any]]:
    """Fetch face detections for a single Immich asset."""
    client = _get_client()
    response = await client.get(
        f"{base_url}{IMMICH_API_FACES}",
        headers={"x-api-key": api_key, "Accept": "application/json"},
        params={"id": asset_id},
    )
    response.raise_for_status()
    data = response.json()
    return data if isinstance(data, list) else []


def get_person_thumbnail_url(base_url: str, person_id: str) -> str:
    """Build Immich person thumbnail URL."""
    return f"{base_url}{IMMICH_API_PERSON_THUMBNAIL.format(person_id=person_id)}"


async def get_person_thumbnail_bytes(
    base_url: str,
    api_key: str,
    person_id: str,
    *,
    max_bytes: int = 10 * 1024 * 1024,
) -> bytes:
    """Fetch an Immich person thumbnail for storage in Journiv."""
    client = _get_client()
    content = bytearray()
    async with client.stream(
        "GET",
        get_person_thumbnail_url(base_url, person_id),
        headers={"x-api-key": api_key, "Accept": "image/*"},
    ) as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes():
            content.extend(chunk)
            if len(content) > max_bytes:
                raise ValueError("Immich person thumbnail exceeds maximum profile image size")
    return bytes(content)


def get_cached_asset_type(user_id: str, asset_id: str) -> Optional[AssetType]:
    """
    Try to find asset type in local integration cache.
    """
    try:
        cache = _get_cache()
        cached_data = cache.get(scope_id=user_id, cache_type="assets")
        if cached_data and "items" in cached_data:
            for item in cached_data["items"]:
                if item.get("id") == asset_id:
                    return _map_asset_type(item.get("type", "OTHER"))
    except Exception:
        pass
    return None


def get_cached_live_photo_parent_id(user_id: str, asset_id: str) -> Optional[str]:
    """
    Look up the parent photo ID for a Live Photo companion video in cache.

    Checks both the per-asset resolution cache and the synced asset list cache
    (where parent photos carry `livePhotoVideoId == asset_id`).
    """
    try:
        cache = _get_cache()
        direct = cache.get(
            scope_id=f"{user_id}__{asset_id}",
            cache_type="live_photo_parent",
        )
        if isinstance(direct, dict):
            parent_id = direct.get("parent_id")
            if isinstance(parent_id, str) and parent_id and parent_id != asset_id:
                return parent_id

        cached_data = cache.get(scope_id=user_id, cache_type="assets")
        if cached_data and "items" in cached_data:
            for item in cached_data["items"]:
                if item.get("livePhotoVideoId") == asset_id:
                    parent_id = item.get("id")
                    if isinstance(parent_id, str) and parent_id and parent_id != asset_id:
                        return parent_id
    except Exception:
        pass
    return None


def _cache_live_photo_parent_id(user_id: str, video_asset_id: str, parent_asset_id: str) -> None:
    """Persist a resolved Live Photo video -> parent photo mapping in cache."""
    try:
        cache = _get_cache()
        cache.set(
            scope_id=f"{user_id}__{video_asset_id}",
            cache_type="live_photo_parent",
            value={"parent_id": parent_asset_id},
            ttl_seconds=IMMICH_LIVE_PHOTO_PARENT_CACHE_TTL_SECONDS,
        )
    except Exception as e:
        log_warning(e, f"Failed to cache Immich live photo parent for {video_asset_id}: {e}")


async def resolve_live_photo_parent_id(
    user_id: str,
    base_url: str,
    api_key: str,
    asset_id: str,
) -> Optional[str]:
    """
    Resolve the parent photo asset ID for an Immich Live Photo companion video.

    Immich does not always generate thumbnails for the motion-video part of a
    Live Photo (`GET /api/assets/{video_id}/thumbnail` returns 404). When that
    happens, we inspect the video asset's timestamps and query Immich's
    metadata search within a narrow window for an IMAGE whose
    `livePhotoVideoId` matches `asset_id`.
    """
    cached_parent_id = get_cached_live_photo_parent_id(user_id, asset_id)
    if cached_parent_id:
        return cached_parent_id

    try:
        info = await get_asset_info(base_url, api_key, asset_id, max_retries=0)
    except ImmichAssetNotFoundError:
        return None
    except Exception as e:
        log_warning(e, f"Failed to inspect Immich asset {asset_id} for Live Photo parent: {e}")
        return None

    if not info or info.get("type") != "VIDEO":
        return None

    exif_info = info.get("exifInfo") or {}
    taken_dt = _parse_immich_datetime(
        exif_info.get("dateTimeOriginal")
        or info.get("fileCreatedAt")
        or info.get("localDateTime")
    )
    created_dt = _parse_immich_datetime(info.get("createdAt"))

    window = timedelta(seconds=IMMICH_LIVE_PHOTO_SEARCH_WINDOW_SECONDS)
    search_payloads: List[Dict[str, Any]] = []
    if taken_dt is not None:
        search_payloads.append({
            "type": "IMAGE",
            "takenAfter": (taken_dt - window).isoformat().replace("+00:00", "Z"),
            "takenBefore": (taken_dt + window).isoformat().replace("+00:00", "Z"),
            "size": 50,
        })
    if created_dt is not None and (
        taken_dt is None
        or abs((created_dt - taken_dt).total_seconds()) > IMMICH_LIVE_PHOTO_SEARCH_WINDOW_SECONDS
    ):
        search_payloads.append({
            "type": "IMAGE",
            "createdAfter": (created_dt - window).isoformat().replace("+00:00", "Z"),
            "createdBefore": (created_dt + window).isoformat().replace("+00:00", "Z"),
            "size": 50,
        })

    if not search_payloads:
        return None

    client = _get_client()
    headers = {
        "x-api-key": api_key,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }

    for base_payload in search_payloads:
        try:
            page = 1
            for _ in range(IMMICH_LIVE_PHOTO_SEARCH_MAX_PAGES):
                response = await client.post(
                    f"{base_url}{IMMICH_API_SEARCH_METADATA}",
                    headers=headers,
                    json={**base_payload, "page": page},
                )
                if response.status_code != 200:
                    break
                assets_section = response.json().get("assets") or {}
                items = assets_section.get("items", [])
                for item in items:
                    if item.get("livePhotoVideoId") == asset_id:
                        parent_id = item.get("id")
                        if isinstance(parent_id, str) and parent_id and parent_id != asset_id:
                            _cache_live_photo_parent_id(user_id, asset_id, parent_id)
                            return parent_id

                raw_next_page = assets_section.get("nextPage")
                if raw_next_page is None:
                    break
                try:
                    next_page = int(raw_next_page)
                except (TypeError, ValueError):
                    break
                if next_page <= page:
                    break
                page = next_page
        except Exception as e:
            log_warning(e, f"Live Photo parent search failed for Immich asset {asset_id}: {e}")

    return None


def get_asset_url(
    base_url: str,
    asset_id: str,
    variant: str,
    asset_type: AssetType = AssetType.IMAGE,
) -> str:
    """
    Get the Immich URL for a given asset and variant.

    For variant='original', uses the provided asset_type to determine
    if it's a video playback URL or image thumbnail.

    Images are requested with edited=true so a photo cropped or rotated in
    Immich looks the same in Journiv. Immich returns the unedited image when
    there are no edits, and versions before 2.5 ignore the parameter.
    """
    thumbnail_url = f"{base_url}{IMMICH_API_ASSET_THUMBNAIL.format(asset_id=asset_id)}"
    if variant == "thumbnail":
        return f"{thumbnail_url}?edited=true"

    if variant == "original":
        if asset_type == AssetType.VIDEO:
            return f"{base_url}/api/assets/{asset_id}/video/playback"
        else:
            # Default to image (preview)
            # Use thumbnail?size=preview to get JPEG/WebP (avoids HEIC issues)
            return f"{thumbnail_url}?size=preview&edited=true"

    raise ValueError(f"Unknown variant {variant}")


def _build_signed_proxy_url(
    provider: Union[IntegrationProvider, str],
    asset_id: str,
    user_id: str,
    variant: str,
    ttl_seconds: int,
) -> str:
    # Handle both enum and string types for provider
    provider_value = provider.value if isinstance(provider, IntegrationProvider) else provider
    expires_at = int(time.time()) + ttl_seconds
    query = build_signed_query(provider_value, variant, asset_id, str(user_id), expires_at)
    return (
        f"/api/v1/integrations/{provider_value}/proxy/{asset_id}/{variant}"
        f"?{urlencode(query)}"
    )


def _map_asset_type(immich_type: str) -> AssetType:
    """
    Map Immich asset type to AssetType enum.

    Immich types: IMAGE, VIDEO
    """
    type_map = {
        "IMAGE": AssetType.IMAGE,
        "VIDEO": AssetType.VIDEO,
    }
    return type_map.get(immich_type, AssetType.OTHER)
