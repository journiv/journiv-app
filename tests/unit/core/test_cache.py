"""Unit tests for InMemoryCache and RedisCache, including atomic getdel."""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import MagicMock

import fakeredis
import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import cache as cache_module
from app.core.cache import InMemoryCache, RedisCache, create_cache
from app.core.config import Settings
from app.plus import _proxy as plus_proxy


def test_in_memory_cache_basic_operations():
    cache = InMemoryCache()
    assert cache.get("missing") is None

    cache.set("k1", {"a": 1}, ex=60)
    assert cache.get("k1") == {"a": 1}

    cache.delete("k1")
    assert cache.get("k1") is None

    cache.set("ns:a", 1)
    cache.set("ns:b", 2)
    cache.set("other:c", 3)
    assert cache.delete_prefix("ns:") == 2
    assert cache.get("ns:a") is None
    assert cache.get("ns:b") is None
    assert cache.get("other:c") == 3

    cache.clear()
    assert cache.get("other:c") is None


def test_in_memory_cache_getdel_single_use():
    cache = InMemoryCache()
    cache.set("ticket:abc", {"user": "alice"}, ex=60)

    assert cache.getdel("ticket:abc") == {"user": "alice"}
    assert cache.getdel("ticket:abc") is None
    assert cache.get("ticket:abc") is None


def test_in_memory_cache_getdel_respects_expiry(monkeypatch):
    now = 1_000_000.0
    monkeypatch.setattr(time, "time", lambda: now)

    cache = InMemoryCache()
    cache.set("ticket:expiring", {"user": "alice"}, ex=10)

    now += 11.0
    assert cache.getdel("ticket:expiring") is None
    assert "ticket:expiring" not in cache._store


def test_in_memory_cache_getdel_is_atomic_under_concurrency():
    cache = InMemoryCache()
    workers = 16

    for round_idx in range(25):
        key = f"ticket:race-{round_idx}"
        cache.set(key, {"round": round_idx}, ex=60)
        barrier = threading.Barrier(workers)

        def _consume(
            b: threading.Barrier = barrier,
            k: str = key,
        ) -> object:
            b.wait()
            return cache.getdel(k)

        with ThreadPoolExecutor(max_workers=workers) as pool:
            results = list(pool.map(lambda _: _consume(), range(workers)))

        winners = [r for r in results if r is not None]
        assert winners == [{"round": round_idx}]


def test_redis_cache_getdel_roundtrip_with_fakeredis():
    fake = fakeredis.FakeRedis(decode_responses=True)
    cache = RedisCache(fake)

    cache.set("ticket:xyz", {"access_token": "tok"}, ex=60)
    assert cache.getdel("ticket:xyz") == {"access_token": "tok"}
    assert cache.getdel("ticket:xyz") is None
    assert cache.get("ticket:xyz") is None


def test_redis_cache_getdel_uses_single_redis_command():
    mock_redis = MagicMock()
    mock_redis.getdel.return_value = '{"ok": true}'
    cache = RedisCache(mock_redis)

    result = cache.getdel("ticket:single-cmd")

    assert result == {"ok": True}
    mock_redis.getdel.assert_called_once_with("ticket:single-cmd")
    mock_redis.get.assert_not_called()
    mock_redis.delete.assert_not_called()


def test_create_cache_redacts_redis_password_on_connection_error(monkeypatch, caplog):
    secret = "redis-super-secret-password"
    bad_url = f"redis://default:{secret}@valkey.example:6379/0"

    import redis

    def _fail_from_url(*_args, **_kwargs):
        raise redis.ConnectionError("connection refused")

    monkeypatch.setattr(redis, "from_url", _fail_from_url)

    with caplog.at_level(logging.ERROR, logger=cache_module.__name__):
        instance = create_cache(bad_url)

    assert isinstance(instance, InMemoryCache)
    assert any("Failed to connect to Redis" in rec.message for rec in caplog.records)
    assert all(secret not in rec.message for rec in caplog.records)
    assert any("redis://default:***@valkey.example:6379/0" in rec.message for rec in caplog.records)


def test_settings_celery_default_log_redacts_redis_password(caplog):
    secret = "celery-redis-secret-123"
    redis_url = f"redis://:{secret}@valkey.example:6379/0"

    with caplog.at_level(logging.INFO, logger="app.core.config"):
        settings_obj = Settings(
            secret_key="a" * 40,
            redis_url=redis_url,
            celery_broker_url=None,
            celery_result_backend=None,
        )

    assert settings_obj.celery_broker_url == redis_url
    assert any("Defaulting to REDIS_URL" in rec.message for rec in caplog.records)
    assert all(secret not in rec.message for rec in caplog.records)


def test_plus_proxy_error_log_redacts_service_url_credentials(monkeypatch, caplog):
    secret = "sidecar-secret-pass"
    api_router, _ = plus_proxy.build_proxy_routers(f"http://svc:{secret}@plus-sidecar:8001")
    test_app = FastAPI()
    test_app.include_router(api_router, prefix="/api/v1")

    async def _fail_request(*_args, **_kwargs):
        raise httpx.ConnectError("connection refused")

    monkeypatch.setattr(plus_proxy._proxy_client, "request", _fail_request)

    with caplog.at_level(logging.ERROR, logger=plus_proxy.__name__):
        resp = TestClient(test_app).get("/api/v1/plus/status")

    assert resp.status_code == 503
    assert any("Cannot reach Plus sidecar" in rec.message for rec in caplog.records)
    assert all(secret not in rec.message for rec in caplog.records)
    assert any("http://svc:***@plus-sidecar:8001/api/v1/plus/status" in rec.message for rec in caplog.records)


def test_create_cache_redacts_query_string_password_and_checks_getdel(monkeypatch, caplog):
    secret = "query-redis-secret-789"
    query_url = f"redis://valkey.example:6379/0?password={secret}&ssl=true"

    import redis

    mock_client = MagicMock()
    mock_client.ping.return_value = True
    mock_client.getdel.side_effect = redis.ResponseError("unknown command `GETDEL`")
    monkeypatch.setattr(redis, "from_url", lambda *_a, **_kw: mock_client)

    with caplog.at_level(logging.ERROR, logger=cache_module.__name__):
        instance = create_cache(query_url)

    assert isinstance(instance, InMemoryCache)
    mock_client.ping.assert_called_once()
    mock_client.getdel.assert_called_once()
    assert all(secret not in rec.message for rec in caplog.records)
    assert any("password=***" in rec.message for rec in caplog.records)


def test_settings_celery_default_log_redacts_query_string_password(caplog):
    secret = "celery-query-secret-456"
    redis_url = f"redis://valkey.example:6379/0?password={secret}"

    with caplog.at_level(logging.INFO, logger="app.core.config"):
        settings_obj = Settings(
            secret_key="a" * 40,
            redis_url=redis_url,
            celery_broker_url=None,
            celery_result_backend=None,
        )

    assert settings_obj.celery_broker_url == redis_url
    assert any("Defaulting to REDIS_URL" in rec.message for rec in caplog.records)
    assert all(secret not in rec.message for rec in caplog.records)
    assert any("password=***" in rec.message for rec in caplog.records)


def test_plus_proxy_error_log_redacts_query_string_token(monkeypatch, caplog):
    secret = "sidecar-query-token-321"
    api_router, _ = plus_proxy.build_proxy_routers(
        f"http://plus-sidecar:8001?token={secret}"
    )
    test_app = FastAPI()
    test_app.include_router(api_router, prefix="/api/v1")

    async def _fail_request(*_args, **_kwargs):
        raise httpx.TimeoutException("timed out")

    monkeypatch.setattr(plus_proxy._proxy_client, "request", _fail_request)

    with caplog.at_level(logging.ERROR, logger=plus_proxy.__name__):
        resp = TestClient(test_app).get("/api/v1/plus/status")

    assert resp.status_code == 504
    assert all(secret not in rec.message for rec in caplog.records)
    assert any("token=***" in rec.message for rec in caplog.records)
