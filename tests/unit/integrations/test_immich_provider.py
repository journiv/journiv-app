
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from app.integrations import immich
from app.integrations.immich import IMMICH_API_SEARCH_METADATA
from app.models.integration import AssetType, Integration, IntegrationProvider
from app.models.user import User


class TestImmichProvider:

    @pytest.mark.asyncio
    async def test_list_assets_requests_sorted_live_response(self):
        """Test that list_assets requests descending order from API."""
        # Setup Mocks
        mock_user = User(id="00000000-0000-0000-0000-000000000000")
        mock_integration = Integration(
            id="00000000-0000-0000-0000-000000000000",
            user_id="00000000-0000-0000-0000-000000000000",
            provider=IntegrationProvider.IMMICH,
            is_active=True,
            base_url="http://immich",
            access_token_encrypted="enc",
            external_user_id="immich-user-1",
        )

        response_json = {
            "assets": {"items": [], "total": 0}
        }

        # Mock dependencies
        with patch("app.integrations.immich._get_cache") as mock_cache_get:
            mock_cache = MagicMock()
            mock_cache.get.return_value = None # Force live fetch
            mock_cache_get.return_value = mock_cache


            with patch("app.integrations.immich._get_client") as mock_client_get:
                mock_client = AsyncMock()
                # Ensure the response object is a regular MagicMock, not Async
                mock_response = MagicMock()
                mock_response.json.return_value = response_json
                mock_response.raise_for_status = MagicMock()

                mock_client.post.return_value = mock_response
                mock_client_get.return_value = mock_client

                with patch("app.integrations.immich.decrypt_token", return_value="key"):
                    # Execute
                    await immich.list_assets(
                        session=MagicMock(),
                        user=mock_user,
                        integration=mock_integration,
                        page=1
                    )

                    # Verify API call included order: desc
                    call_kwargs = mock_client.post.call_args.kwargs
                    assert call_kwargs['json']['order'] == 'desc'

    @pytest.mark.asyncio
    async def test_list_assets_passes_date_range_and_bypasses_cache(self):
        """Date-filtered queries pass UTC takenAfter/takenBefore and skip cache."""
        mock_user = User(id="00000000-0000-0000-0000-000000000000")
        mock_integration = Integration(
            id="00000000-0000-0000-0000-000000000000",
            user_id="00000000-0000-0000-0000-000000000000",
            provider=IntegrationProvider.IMMICH,
            is_active=True,
            base_url="http://immich",
            access_token_encrypted="enc",
            external_user_id="immich-user-1",
        )
        taken_after = datetime(2026, 8, 10, 4, 0, 0, tzinfo=timezone.utc)
        taken_before = datetime(2026, 8, 11, 3, 59, 59, tzinfo=timezone.utc)

        with patch("app.integrations.immich._get_cache") as mock_cache_get, \
             patch("app.integrations.immich._get_client") as mock_client_get, \
             patch("app.integrations.immich.decrypt_token", return_value="key"):
            mock_cache = MagicMock()
            mock_cache.get.return_value = {"items": [{"id": "stale", "type": "IMAGE"}]}
            mock_cache_get.return_value = mock_cache

            mock_client = AsyncMock()
            mock_response = MagicMock()
            mock_response.json.return_value = {"assets": {"items": [], "total": 0}}
            mock_response.raise_for_status = MagicMock()
            mock_client.post.return_value = mock_response
            mock_client_get.return_value = mock_client

            await immich.list_assets(
                session=MagicMock(),
                user=mock_user,
                integration=mock_integration,
                page=1,
                taken_after=taken_after,
                taken_before=taken_before,
            )

        mock_cache.get.assert_not_called()
        payload = mock_client.post.call_args.kwargs["json"]
        assert payload["takenAfter"] == "2026-08-10T04:00:00Z"
        assert payload["takenBefore"] == "2026-08-11T03:59:59Z"

    @pytest.mark.asyncio
    async def test_list_assets_rejects_inverted_date_range(self):
        mock_user = User(id="00000000-0000-0000-0000-000000000000")
        mock_integration = Integration(
            id="00000000-0000-0000-0000-000000000000",
            user_id="00000000-0000-0000-0000-000000000000",
            provider=IntegrationProvider.IMMICH,
            is_active=True,
            base_url="http://immich",
            access_token_encrypted="enc",
            external_user_id="immich-user-1",
        )
        with pytest.raises(ValueError, match="taken_after must not be after taken_before"):
            await immich.list_assets(
                session=MagicMock(),
                user=mock_user,
                integration=mock_integration,
                taken_after=datetime(2026, 8, 12, tzinfo=timezone.utc),
                taken_before=datetime(2026, 8, 10, tzinfo=timezone.utc),
            )

    @pytest.mark.asyncio
    async def test_ensure_album_exists_found_existing(self):
        """Test ensure_album_exists returns ID when album already exists."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "Journiv"
        existing_id = "existing-uuid"

        with patch("app.integrations.immich.get_album_id_by_name", new_callable=AsyncMock) as mock_get_id:
            mock_get_id.return_value = existing_id

            # Execute
            result = await immich.ensure_album_exists(base_url, api_key, album_name)

            # Verify
            assert result == existing_id
            mock_get_id.assert_called_once_with(base_url, api_key, album_name)

    @pytest.mark.asyncio
    async def test_ensure_album_exists_create_new(self):
        """Test ensure_album_exists creates new album when not found."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "Journiv"
        new_id = "new-uuid"

        with patch("app.integrations.immich.get_album_id_by_name", new_callable=AsyncMock) as mock_get_id:
            mock_get_id.return_value = None  # Not found initially

            with patch("app.integrations.immich.create_album", new_callable=AsyncMock) as mock_create:
                mock_create.return_value = new_id

                # Execute
                result = await immich.ensure_album_exists(base_url, api_key, album_name)

                # Verify
                assert result == new_id
                mock_get_id.assert_called_once_with(base_url, api_key, album_name)
                mock_create.assert_called_once_with(base_url, api_key, album_name)

    @pytest.mark.asyncio
    async def test_ensure_album_exists_race_condition(self):
        """Test ensure_album_exists handles race condition (creation fails but exists)."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "Journiv"
        race_id = "race-uuid"

        with patch("app.integrations.immich.get_album_id_by_name", new_callable=AsyncMock) as mock_get_id:
            # First call -> None (not found), Second call -> ID (found)
            mock_get_id.side_effect = [None, race_id]

            with patch("app.integrations.immich.create_album", new_callable=AsyncMock) as mock_create:
                # Creation fails (e.g. someone else created it in between)
                mock_create.side_effect = ValueError("Album already exists")

                # Execute
                result = await immich.ensure_album_exists(base_url, api_key, album_name)

                # Verify
                assert result == race_id
                assert mock_get_id.call_count == 2
                mock_create.assert_called_once()


    @pytest.mark.asyncio
    async def test_get_album_id_by_name_found(self):
        """Test get_album_id_by_name finds the correct album."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "Target Album"

        albums_response = [
            {"id": "id-1", "albumName": "Other Album"},
            {"id": "target-id", "albumName": "Target Album"},
            {"id": "id-2", "albumName": "Another Album"},
        ]

        with patch("httpx.AsyncClient") as mock_client_cls:
            mock_client = AsyncMock()
            mock_client.__aenter__.return_value = mock_client
            mock_client_cls.return_value = mock_client

            mock_response = MagicMock()
            mock_response.json.return_value = albums_response
            mock_response.raise_for_status = MagicMock()
            mock_client.get.return_value = mock_response

            # Execute
            result = await immich.get_album_id_by_name(base_url, api_key, album_name)

            # Verify
            assert result == "target-id"
            mock_client.get.assert_called_once()
            assert mock_client.get.call_args[0][0] == f"{base_url}/api/albums"

    @pytest.mark.asyncio
    async def test_get_album_id_by_name_not_found(self):
        """Test get_album_id_by_name returns None if not found."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "Non Existent"

        albums_response = [
            {"id": "id-1", "albumName": "Other Album"},
        ]

        with patch("httpx.AsyncClient") as mock_client_cls:
            mock_client = AsyncMock()
            mock_client.__aenter__.return_value = mock_client
            mock_client_cls.return_value = mock_client

            mock_response = MagicMock()
            mock_response.json.return_value = albums_response
            mock_client.get.return_value = mock_response

            # Execute
            result = await immich.get_album_id_by_name(base_url, api_key, album_name)

            # Verify
            assert result is None

    @pytest.mark.asyncio
    async def test_create_album_success(self):
        """Test create_album calls correct endpoint."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_name = "New Album"
        new_id = "new-uuid"

        with patch("httpx.AsyncClient") as mock_client_cls:
            mock_client = AsyncMock()
            mock_client.__aenter__.return_value = mock_client
            mock_client_cls.return_value = mock_client

            mock_response = MagicMock()
            mock_response.json.return_value = {"id": new_id}
            mock_response.raise_for_status = MagicMock()
            mock_client.post.return_value = mock_response

            # Execute
            result = await immich.create_album(base_url, api_key, album_name)

            # Verify
            assert result == new_id
            mock_client.post.assert_called_once()
            args, kwargs = mock_client.post.call_args
            assert args[0] == f"{base_url}/api/albums"
            assert kwargs['json']['albumName'] == album_name

    @pytest.mark.asyncio
    async def test_add_assets_to_album(self):
        """Test add_assets_to_album calls correct endpoint."""
        base_url = "http://immich.test"
        api_key = "test-key"
        album_id = "album-uuid"
        asset_ids = ["asset-1", "asset-2"]

        with patch("httpx.AsyncClient") as mock_client_cls:
            mock_client = AsyncMock()
            mock_client.__aenter__.return_value = mock_client
            mock_client_cls.return_value = mock_client

            mock_response = MagicMock()
            mock_response.raise_for_status = MagicMock()
            mock_client.put.return_value = mock_response

            # Execute
            await immich.add_assets_to_album(base_url, api_key, album_id, asset_ids)

            # Verify
            mock_client.put.assert_called_once()
            args, kwargs = mock_client.put.call_args
            assert args[0] == f"{base_url}/api/albums/{album_id}/assets"
            assert kwargs['json']['ids'] == asset_ids

    def test_get_asset_url_variants(self):
        """Test URL generation for different asset types."""
        base_url = "http://immich.test"
        asset_id = "asset-1"

        # Image original
        url = immich.get_asset_url(base_url, asset_id, "original", AssetType.IMAGE)
        assert url == f"{base_url}/api/assets/{asset_id}/thumbnail?size=preview&edited=true"

        # Video original
        url = immich.get_asset_url(base_url, asset_id, "original", AssetType.VIDEO)
        assert url == f"{base_url}/api/assets/{asset_id}/video/playback"

        # Thumbnail (type doesn't matter)
        url = immich.get_asset_url(base_url, asset_id, "thumbnail", AssetType.IMAGE)
        assert url == f"{base_url}/api/assets/{asset_id}/thumbnail?edited=true"

    @pytest.mark.asyncio
    async def test_get_asset_info_success(self):
        """Test fetching asset info from Immich."""
        base_url = "http://immich.test"
        api_key = "key"
        asset_id = "asset-1"
        response_data = {"id": asset_id, "type": "VIDEO"}

        with patch("app.integrations.immich._get_client") as mock_get_client:
            mock_client = AsyncMock()
            mock_response = MagicMock()
            mock_response.status_code = 200  # Explicitly set status code
            mock_response.json.return_value = response_data
            mock_response.raise_for_status = MagicMock()
            mock_client.get.return_value = mock_response
            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info(base_url, api_key, asset_id)

            assert result == response_data
            mock_client.get.assert_called_once()
            assert f"/api/assets/{asset_id}" in mock_client.get.call_args[0][0]

    @pytest.mark.asyncio
    async def test_get_asset_info_fallback(self):
        """Test get_asset_info falls back to search on 404."""
        base_url = "http://immich.test"
        api_key = "key"
        asset_id = "asset-1"
        response_data = {"id": asset_id, "type": "VIDEO"}

        with patch("app.integrations.immich._get_client") as mock_get_client:
            mock_client = AsyncMock()

            # First response: 404
            mock_response_404 = MagicMock()
            mock_response_404.status_code = 404
            mock_client.get.return_value = mock_response_404

            # Second response (search): 200
            mock_response_search = MagicMock()
            mock_response_search.status_code = 200
            mock_response_search.json.return_value = {
                "assets": {"items": [response_data]}
            }
            mock_client.post.return_value = mock_response_search

            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info(base_url, api_key, asset_id)

            assert result == response_data
            mock_client.get.assert_called_once()
            mock_client.post.assert_called_once()
            assert IMMICH_API_SEARCH_METADATA in mock_client.post.call_args[0][0]

    @pytest.mark.asyncio
    async def test_get_asset_info_failure(self):
        """A persistent transient failure (connection error) still returns
        {} after retrying, rather than raising — the asset likely still
        exists."""
        with patch("app.integrations.immich._get_client") as mock_get_client, \
             patch("app.integrations.immich.asyncio.sleep", new=AsyncMock()):
            mock_client = AsyncMock()
            mock_client.get.side_effect = httpx.RequestError("Error")
            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info("url", "key", "id")
            assert result == {}
            # Retried up to max_retries (default 2) -> 3 attempts total.
            assert mock_client.get.call_count == 3

    @pytest.mark.asyncio
    async def test_get_asset_info_retries_transient_failure_then_succeeds(self):
        """A timeout followed by a real response must not be treated as a
        permanent failure."""
        response_data = {"id": "asset-1", "type": "IMAGE"}
        with patch("app.integrations.immich._get_client") as mock_get_client, \
             patch("app.integrations.immich.asyncio.sleep", new=AsyncMock()):
            mock_client = AsyncMock()
            ok_response = MagicMock()
            ok_response.status_code = 200
            ok_response.json.return_value = response_data
            mock_client.get.side_effect = [
                httpx.TimeoutException("timed out"),
                ok_response,
            ]
            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info("url", "key", "asset-1")
            assert result == response_data
            assert mock_client.get.call_count == 2

    @pytest.mark.asyncio
    async def test_get_asset_info_raises_not_found_only_on_confirmed_404(self):
        """A 404 from both the direct lookup and the search fallback means
        Immich has confirmed the asset is actually gone."""
        with patch("app.integrations.immich._get_client") as mock_get_client:
            mock_client = AsyncMock()
            direct_404 = MagicMock()
            direct_404.status_code = 404
            mock_client.get.return_value = direct_404
            search_404 = MagicMock()
            search_404.status_code = 404
            mock_client.post.return_value = search_404
            mock_get_client.return_value = mock_client

            with pytest.raises(immich.ImmichAssetNotFoundError):
                await immich.get_asset_info("url", "key", "gone-asset")
            # No retry for a confirmed 404 — it is not transient.
            mock_client.get.assert_called_once()

    @pytest.mark.asyncio
    async def test_get_asset_info_raises_not_found_when_search_returns_empty(self):
        """A 404 direct lookup whose search fallback succeeds but finds
        nothing is also a confirmed absence, not a transient failure."""
        with patch("app.integrations.immich._get_client") as mock_get_client:
            mock_client = AsyncMock()
            direct_404 = MagicMock()
            direct_404.status_code = 404
            mock_client.get.return_value = direct_404
            search_empty = MagicMock()
            search_empty.status_code = 200
            search_empty.json.return_value = {"assets": {"items": []}}
            mock_client.post.return_value = search_empty
            mock_get_client.return_value = mock_client

            with pytest.raises(immich.ImmichAssetNotFoundError):
                await immich.get_asset_info("url", "key", "gone-asset")

    @pytest.mark.asyncio
    @pytest.mark.parametrize("status_code", [400, 401, 403])
    async def test_get_asset_info_does_not_retry_client_errors(self, status_code):
        """A 4xx (bad key, missing permission, Immich's 400 for an asset it
        will not show) is not transient: retrying only adds ~3s of backoff."""
        request = httpx.Request("GET", "http://immich.test/api/assets/asset-1")
        with patch("app.integrations.immich._get_client") as mock_get_client, \
             patch("app.integrations.immich.asyncio.sleep", new=AsyncMock()) as mock_sleep:
            mock_client = AsyncMock()
            mock_client.get.return_value = httpx.Response(status_code, request=request)
            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info("http://immich.test", "key", "asset-1")

        assert result == {}
        mock_client.get.assert_called_once()
        mock_sleep.assert_not_called()

    @pytest.mark.asyncio
    async def test_get_asset_info_retries_server_errors(self):
        request = httpx.Request("GET", "http://immich.test/api/assets/asset-1")
        with patch("app.integrations.immich._get_client") as mock_get_client, \
             patch("app.integrations.immich.asyncio.sleep", new=AsyncMock()):
            mock_client = AsyncMock()
            mock_client.get.side_effect = [
                httpx.Response(503, request=request),
                httpx.Response(200, request=request, json={"id": "asset-1"}),
            ]
            mock_get_client.return_value = mock_client

            result = await immich.get_asset_info("http://immich.test", "key", "asset-1")

        assert result == {"id": "asset-1"}
        assert mock_client.get.call_count == 2
