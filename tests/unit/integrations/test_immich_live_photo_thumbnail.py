"""
Unit tests for Immich Live Photo motion-video thumbnail resolution (issue #578).

Immich stores a Live Photo as two assets: a still IMAGE whose `livePhotoVideoId`
points to a companion VIDEO asset. Immich often does not generate a thumbnail
for the companion VIDEO asset (`GET /api/assets/{video_id}/thumbnail` returns
404), so Journiv must fall back to the parent IMAGE's thumbnail.
"""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest

from app.core.cache import InMemoryCache
from app.core.scoped_cache import ScopedCache
from app.core.ssrf_guard import ALLOWED_HOST_EXTENSION, ALLOWED_SCHEME_EXTENSION
from app.integrations import immich
from app.integrations import service as service_module
from app.models.integration import AssetType, Integration, IntegrationProvider
from app.models.user import User


def _make_integration(user_id: str) -> Integration:
    return Integration(
        id=uuid4(),
        user_id=user_id,
        provider=IntegrationProvider.IMMICH,
        is_active=True,
        base_url="http://immich.test",
        access_token_encrypted="enc",
        external_user_id="immich-user-1",
    )


class TestImmichLivePhotoListAssets:
    @pytest.mark.asyncio
    async def test_live_list_assets_uses_parent_photo_for_live_photo_video_thumbnail(self):
        user_id = str(uuid4())
        user = User(id=user_id)
        integration = _make_integration(user_id)

        response_json = {
            "assets": {
                "items": [
                    {
                        "id": "photo-1",
                        "type": "IMAGE",
                        "originalFileName": "IMG_0001.HEIC",
                        "livePhotoVideoId": "video-1",
                        "createdAt": "2026-05-01T12:00:00Z",
                    },
                    {
                        "id": "video-1",
                        "type": "VIDEO",
                        "originalFileName": "IMG_0001.MOV",
                        "livePhotoVideoId": None,
                        "createdAt": "2026-05-01T12:00:00Z",
                    },
                ],
                "total": 2,
                "count": 2,
            }
        }

        mock_cache = MagicMock()
        mock_cache.get.return_value = None

        mock_client = AsyncMock()
        mock_response = MagicMock()
        mock_response.json.return_value = response_json
        mock_response.raise_for_status = MagicMock()
        mock_client.post.return_value = mock_response

        with (
            patch("app.integrations.immich._get_cache", return_value=mock_cache),
            patch("app.integrations.immich._get_client", return_value=mock_client),
            patch("app.integrations.immich.decrypt_token", return_value="api-key"),
        ):
            assets = await immich.list_assets(
                session=MagicMock(),
                user=user,
                integration=integration,
                page=1,
                limit=50,
            )

        by_id = {asset.id: asset for asset in assets}
        assert "/proxy/photo-1/thumbnail" in by_id["photo-1"].thumb_url
        assert "/proxy/photo-1/thumbnail" in by_id["video-1"].thumb_url
        assert "/proxy/video-1/original" in by_id["video-1"].original_url
        assert by_id["video-1"].type == AssetType.VIDEO

    @pytest.mark.asyncio
    async def test_cached_list_assets_resolves_parent_across_page_boundary(self):
        user_id = str(uuid4())
        user = User(id=user_id)
        integration = _make_integration(user_id)

        cached_items = [
            {
                "id": "photo-1",
                "type": "IMAGE",
                "originalFileName": "IMG_0001.HEIC",
                "livePhotoVideoId": "video-1",
                "createdAt": "2026-05-01T12:00:00Z",
            },
            {
                "id": "video-1",
                "type": "VIDEO",
                "originalFileName": "IMG_0001.MOV",
                "livePhotoVideoId": None,
                "createdAt": "2026-05-01T12:00:00Z",
            },
        ]

        mock_cache = MagicMock()
        mock_cache.get.return_value = {"items": cached_items}

        with patch("app.integrations.immich._get_cache", return_value=mock_cache):
            page_two = await immich.list_assets(
                session=MagicMock(),
                user=user,
                integration=integration,
                page=2,
                limit=1,
            )

        assert len(page_two) == 1
        assert page_two[0].id == "video-1"
        assert "/proxy/photo-1/thumbnail" in page_two[0].thumb_url
        assert "/proxy/video-1/original" in page_two[0].original_url


class TestImmichResolveLivePhotoParent:
    @pytest.mark.asyncio
    async def test_resolve_parent_from_metadata_search_and_cache(self):
        user_id = str(uuid4())
        cache = ScopedCache(namespace="integrations:immich", cache_backend=InMemoryCache())

        video_info = {
            "id": "video-1",
            "type": "VIDEO",
            "fileCreatedAt": "2026-05-01T12:00:00.000Z",
            "createdAt": "2026-05-01T12:00:05.000Z",
        }
        search_response = MagicMock()
        search_response.status_code = 200
        search_response.json.return_value = {
            "assets": {
                "items": [
                    {"id": "other-photo", "type": "IMAGE", "livePhotoVideoId": None},
                    {"id": "photo-1", "type": "IMAGE", "livePhotoVideoId": "video-1"},
                ]
            }
        }

        mock_client = AsyncMock()
        mock_client.post.return_value = search_response

        with (
            patch("app.integrations.immich._get_cache", return_value=cache),
            patch("app.integrations.immich.get_asset_info", new=AsyncMock(return_value=video_info)) as mock_info,
            patch("app.integrations.immich._get_client", return_value=mock_client),
        ):
            parent_id = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "video-1"
            )
            assert parent_id == "photo-1"
            assert mock_info.await_count == 1
            assert mock_client.post.await_count == 1
            payload = mock_client.post.call_args.kwargs["json"]
            assert payload["type"] == "IMAGE"
            assert payload["takenAfter"] == "2026-05-01T11:59:00Z"
            assert payload["takenBefore"] == "2026-05-01T12:01:00Z"

            # Subsequent lookup hits cache without calling Immich again
            assert immich.get_cached_live_photo_parent_id(user_id, "video-1") == "photo-1"
            cached_parent = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "video-1"
            )
            assert cached_parent == "photo-1"
            assert mock_info.await_count == 1
            assert mock_client.post.await_count == 1

    @pytest.mark.asyncio
    async def test_resolve_parent_skips_non_video_assets(self):
        user_id = str(uuid4())
        cache = ScopedCache(namespace="integrations:immich", cache_backend=InMemoryCache())
        mock_client = AsyncMock()

        with (
            patch("app.integrations.immich._get_cache", return_value=cache),
            patch(
                "app.integrations.immich.get_asset_info",
                new=AsyncMock(return_value={"id": "img-1", "type": "IMAGE"}),
            ),
            patch("app.integrations.immich._get_client", return_value=mock_client),
        ):
            parent_id = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "img-1"
            )

        assert parent_id is None
        mock_client.post.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_resolve_parent_returns_none_when_asset_not_found(self):
        user_id = str(uuid4())
        cache = ScopedCache(namespace="integrations:immich", cache_backend=InMemoryCache())

        with (
            patch("app.integrations.immich._get_cache", return_value=cache),
            patch(
                "app.integrations.immich.get_asset_info",
                new=AsyncMock(side_effect=immich.ImmichAssetNotFoundError("missing-1")),
            ),
        ):
            parent_id = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "missing-1"
            )

        assert parent_id is None

    @pytest.mark.asyncio
    async def test_resolve_parent_follows_pagination_to_page_two(self):
        user_id = str(uuid4())
        cache = ScopedCache(namespace="integrations:immich", cache_backend=InMemoryCache())

        video_info = {
            "id": "video-1",
            "type": "VIDEO",
            "fileCreatedAt": "2026-05-01T12:00:00.000Z",
        }
        page_1_response = MagicMock()
        page_1_response.status_code = 200
        page_1_response.json.return_value = {
            "assets": {
                "items": [
                    {"id": "other-photo-1", "type": "IMAGE", "livePhotoVideoId": None},
                ],
                "nextPage": "2",
            }
        }
        page_2_response = MagicMock()
        page_2_response.status_code = 200
        page_2_response.json.return_value = {
            "assets": {
                "items": [
                    {"id": "photo-page-2", "type": "IMAGE", "livePhotoVideoId": "video-1"},
                ],
                "nextPage": None,
            }
        }

        mock_client = AsyncMock()
        mock_client.post.side_effect = [page_1_response, page_2_response]

        with (
            patch("app.integrations.immich._get_cache", return_value=cache),
            patch("app.integrations.immich.get_asset_info", new=AsyncMock(return_value=video_info)),
            patch("app.integrations.immich._get_client", return_value=mock_client),
        ):
            parent_id = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "video-1"
            )
            assert immich.get_cached_live_photo_parent_id(user_id, "video-1") == "photo-page-2"

        assert parent_id == "photo-page-2"
        assert mock_client.post.await_count == 2
        assert mock_client.post.call_args_list[0].kwargs["json"]["page"] == 1
        assert mock_client.post.call_args_list[1].kwargs["json"]["page"] == 2

    @pytest.mark.asyncio
    async def test_resolve_parent_stops_at_max_pages_cap(self):
        user_id = str(uuid4())
        cache = ScopedCache(namespace="integrations:immich", cache_backend=InMemoryCache())

        video_info = {
            "id": "video-1",
            "type": "VIDEO",
            "fileCreatedAt": "2026-05-01T12:00:00.000Z",
        }

        def _make_page(_url, **_kwargs):
            page = _kwargs["json"]["page"]
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = {
                "assets": {
                    "items": [{"id": f"other-{page}", "type": "IMAGE", "livePhotoVideoId": None}],
                    "nextPage": str(page + 1),
                }
            }
            return resp

        mock_client = AsyncMock()
        mock_client.post.side_effect = _make_page

        with (
            patch("app.integrations.immich._get_cache", return_value=cache),
            patch("app.integrations.immich.get_asset_info", new=AsyncMock(return_value=video_info)),
            patch("app.integrations.immich._get_client", return_value=mock_client),
        ):
            parent_id = await immich.resolve_live_photo_parent_id(
                user_id, "http://immich.test", "api-key", "video-1"
            )

        assert parent_id is None
        assert mock_client.post.await_count == immich.IMMICH_LIVE_PHOTO_SEARCH_MAX_PAGES


class TestFetchProxyAssetLivePhotoFallback:
    @pytest.mark.asyncio
    async def test_thumbnail_404_falls_back_to_live_photo_parent(self):
        user_id = uuid4()

        response_404 = MagicMock(spec=httpx.Response)
        response_404.status_code = 404
        response_404.aclose = AsyncMock()

        response_200 = MagicMock(spec=httpx.Response)
        response_200.status_code = 200

        built_requests: list[httpx.Request] = []

        def _build_request(method, url, headers=None, extensions=None):
            req = httpx.Request(method, url, headers=headers, extensions=extensions)
            built_requests.append(req)
            return req

        mock_client = MagicMock()
        mock_client.build_request.side_effect = _build_request
        mock_client.send = AsyncMock(side_effect=[response_404, response_200])

        with (
            patch.object(
                service_module,
                "get_integration_credentials",
                new=AsyncMock(return_value=("http://immich.test", "encrypted")),
            ),
            patch.object(service_module, "decrypt_token", return_value="api-key"),
            patch.object(service_module, "_get_proxy_client", new=AsyncMock(return_value=mock_client)),
            patch.object(immich, "get_cached_live_photo_parent_id", return_value=None),
            patch.object(
                immich,
                "resolve_live_photo_parent_id",
                new=AsyncMock(return_value="photo-1"),
            ) as mock_resolve,
        ):
            result = await service_module.fetch_proxy_asset(
                user_id=user_id,
                provider=IntegrationProvider.IMMICH,
                asset_id="video-1",
                variant="thumbnail",
            )

        assert result is response_200
        response_404.aclose.assert_awaited_once()
        mock_resolve.assert_awaited_once_with(str(user_id), "http://immich.test", "api-key", "video-1")
        assert len(built_requests) == 2
        assert str(built_requests[0].url) == "http://immich.test/api/assets/video-1/thumbnail?edited=true"
        assert str(built_requests[1].url) == "http://immich.test/api/assets/photo-1/thumbnail?edited=true"
        assert built_requests[1].extensions[ALLOWED_HOST_EXTENSION] == "immich.test"
        assert built_requests[1].extensions[ALLOWED_SCHEME_EXTENSION] == "http"

    @pytest.mark.asyncio
    async def test_thumbnail_uses_cached_live_photo_parent_directly(self):
        user_id = uuid4()
        response_200 = MagicMock(spec=httpx.Response)
        response_200.status_code = 200

        built_requests: list[httpx.Request] = []

        def _build_request(method, url, headers=None, extensions=None):
            req = httpx.Request(method, url, headers=headers, extensions=extensions)
            built_requests.append(req)
            return req

        mock_client = MagicMock()
        mock_client.build_request.side_effect = _build_request
        mock_client.send = AsyncMock(return_value=response_200)

        with (
            patch.object(
                service_module,
                "get_integration_credentials",
                new=AsyncMock(return_value=("http://immich.test", "encrypted")),
            ),
            patch.object(service_module, "decrypt_token", return_value="api-key"),
            patch.object(service_module, "_get_proxy_client", new=AsyncMock(return_value=mock_client)),
            patch.object(immich, "get_cached_live_photo_parent_id", return_value="photo-1"),
            patch.object(immich, "resolve_live_photo_parent_id", new=AsyncMock()) as mock_resolve,
        ):
            result = await service_module.fetch_proxy_asset(
                user_id=user_id,
                provider=IntegrationProvider.IMMICH,
                asset_id="video-1",
                variant="thumbnail",
            )

        assert result is response_200
        assert len(built_requests) == 1
        assert str(built_requests[0].url) == "http://immich.test/api/assets/photo-1/thumbnail?edited=true"
        mock_resolve.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_thumbnail_404_returns_original_404_when_no_parent_found(self):
        user_id = uuid4()

        response_404 = MagicMock(spec=httpx.Response)
        response_404.status_code = 404
        response_404.aclose = AsyncMock()

        mock_client = MagicMock()
        mock_client.build_request.side_effect = lambda method, url, headers=None, extensions=None: (
            httpx.Request(method, url, headers=headers, extensions=extensions)
        )
        mock_client.send = AsyncMock(return_value=response_404)

        with (
            patch.object(
                service_module,
                "get_integration_credentials",
                new=AsyncMock(return_value=("http://immich.test", "encrypted")),
            ),
            patch.object(service_module, "decrypt_token", return_value="api-key"),
            patch.object(service_module, "_get_proxy_client", new=AsyncMock(return_value=mock_client)),
            patch.object(immich, "get_cached_live_photo_parent_id", return_value=None),
            patch.object(
                immich,
                "resolve_live_photo_parent_id",
                new=AsyncMock(return_value=None),
            ),
        ):
            result = await service_module.fetch_proxy_asset(
                user_id=user_id,
                provider=IntegrationProvider.IMMICH,
                asset_id="missing-1",
                variant="thumbnail",
            )

        assert result is response_404
        response_404.aclose.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_thumbnail_404_closes_response_on_cancelled_error(self):
        user_id = uuid4()

        response_404 = MagicMock(spec=httpx.Response)
        response_404.status_code = 404
        response_404.aclose = AsyncMock()

        mock_client = MagicMock()
        mock_client.build_request.side_effect = lambda method, url, headers=None, extensions=None: (
            httpx.Request(method, url, headers=headers, extensions=extensions)
        )
        mock_client.send = AsyncMock(return_value=response_404)

        with (
            patch.object(
                service_module,
                "get_integration_credentials",
                new=AsyncMock(return_value=("http://immich.test", "encrypted")),
            ),
            patch.object(service_module, "decrypt_token", return_value="api-key"),
            patch.object(service_module, "_get_proxy_client", new=AsyncMock(return_value=mock_client)),
            patch.object(immich, "get_cached_live_photo_parent_id", return_value=None),
            patch.object(
                immich,
                "resolve_live_photo_parent_id",
                new=AsyncMock(side_effect=asyncio.CancelledError()),
            ),
        ):
            with pytest.raises(asyncio.CancelledError):
                await service_module.fetch_proxy_asset(
                    user_id=user_id,
                    provider=IntegrationProvider.IMMICH,
                    asset_id="video-1",
                    variant="thumbnail",
                )

        response_404.aclose.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_thumbnail_404_closes_response_on_unexpected_exception(self):
        user_id = uuid4()

        response_404 = MagicMock(spec=httpx.Response)
        response_404.status_code = 404
        response_404.aclose = AsyncMock()

        mock_client = MagicMock()
        mock_client.build_request.side_effect = lambda method, url, headers=None, extensions=None: (
            httpx.Request(method, url, headers=headers, extensions=extensions)
        )
        mock_client.send = AsyncMock(return_value=response_404)

        with (
            patch.object(
                service_module,
                "get_integration_credentials",
                new=AsyncMock(return_value=("http://immich.test", "encrypted")),
            ),
            patch.object(service_module, "decrypt_token", return_value="api-key"),
            patch.object(service_module, "_get_proxy_client", new=AsyncMock(return_value=mock_client)),
            patch.object(immich, "get_cached_live_photo_parent_id", return_value=None),
            patch.object(
                immich,
                "resolve_live_photo_parent_id",
                new=AsyncMock(side_effect=RuntimeError("boom")),
            ),
        ):
            with pytest.raises(RuntimeError, match="boom"):
                await service_module.fetch_proxy_asset(
                    user_id=user_id,
                    provider=IntegrationProvider.IMMICH,
                    asset_id="video-1",
                    variant="thumbnail",
                )

        response_404.aclose.assert_awaited_once()
