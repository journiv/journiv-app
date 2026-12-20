"""Unit tests for InMemoryCache and RedisCache, including atomic getdel."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import MagicMock

import fakeredis

from app.core.cache import InMemoryCache, RedisCache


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
