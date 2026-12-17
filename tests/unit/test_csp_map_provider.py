"""
Unit tests for the Atlas map-provider CSP plumbing in app.core.csp_config.

The browser fetches the MapLibre basemap (style JSON, vector tiles, glyphs,
sprites) directly from the configured provider, so its HTTP(S) origin must be
allowed in connect-src and img-src. The origin is derived from
settings.map_style_url / map_style_url_dark so a self-hosted provider needs no
code change.
"""
import pytest

from app.core.config import settings
from app.core.csp_config import (
    CSPConfig,
    CSPEnvironment,
    _http_origin,
    _map_provider_origins,
)

OPENFREEMAP = "https://tiles.openfreemap.org"


class TestHttpOrigin:
    @pytest.mark.parametrize(
        "url,expected",
        [
            ("https://tiles.openfreemap.org/styles/liberty", OPENFREEMAP),
            ("http://localhost:8080/style.json", "http://localhost:8080"),
            ("https://maps.example.com:8443/s", "https://maps.example.com:8443"),
            ("https://Tiles.OpenFreeMap.org/x", "https://tiles.openfreemap.org"),
            ("http://[::1]:8080/s", "http://[::1]:8080"),
            ("http://maps.example.com:abc/s", None),  # malformed port
            ("http://[::1/s", None),                  # malformed host
            ("/local/style.json", None),        # relative
            ("pmtiles://x/y.pmtiles", None),    # non-http scheme
            ("", None),
            ("   ", None),
            (None, None),
            (123, None),
        ],
    )
    def test_http_origin(self, url, expected):
        assert _http_origin(url) == expected


class TestMapProviderOrigins:
    def test_default_is_openfreemap(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url",
                            "https://tiles.openfreemap.org/styles/liberty")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        assert _map_provider_origins() == [OPENFREEMAP]

    def test_dark_variant_on_different_origin_is_added(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "https://a.example/l.json")
        monkeypatch.setattr(settings, "map_style_url_dark", "https://b.example/d.json")
        assert _map_provider_origins() == ["https://a.example", "https://b.example"]

    def test_same_origin_light_and_dark_deduped(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "https://x.example/l.json")
        monkeypatch.setattr(settings, "map_style_url_dark", "https://x.example/d.json")
        assert _map_provider_origins() == ["https://x.example"]

    def test_relative_url_contributes_nothing(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "/tiles/style.json")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        assert _map_provider_origins() == []


class TestCSPPolicyInjection:
    def _policy(self, env):
        return CSPConfig(env).get_csp_policy("https://journiv.example")

    def test_production_connect_and_img_src_get_provider_origin(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url",
                            "https://tiles.openfreemap.org/styles/liberty")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        policy = self._policy(CSPEnvironment.PRODUCTION)
        directives = {
            d.split(" ", 1)[0]: d for d in policy.split("; ")
        }
        assert OPENFREEMAP in directives["connect-src"]
        assert OPENFREEMAP in directives["img-src"]

    def test_development_connect_src_gets_provider_origin(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "https://tiles.openfreemap.org/x")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        policy = self._policy(CSPEnvironment.DEVELOPMENT)
        connect = next(d for d in policy.split("; ") if d.startswith("connect-src "))
        assert OPENFREEMAP in connect

    def test_self_hosted_origin_follows_config(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url",
                            "https://maps.internal.lan:9000/styles/dark.json")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        policy = self._policy(CSPEnvironment.PRODUCTION)
        assert "https://maps.internal.lan:9000" in policy
        assert OPENFREEMAP not in policy  # only the configured origin

    def test_relative_style_url_adds_nothing(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "/style.json")
        monkeypatch.setattr(settings, "map_style_url_dark", None)
        before = CSPConfig(CSPEnvironment.PRODUCTION)._production_config()
        policy = self._policy(CSPEnvironment.PRODUCTION)
        # connect-src is unchanged from the static production baseline
        baseline_connect = " ".join(before["directives"]["connect-src"])
        rendered_connect = next(
            d for d in policy.split("; ") if d.startswith("connect-src ")
        )
        assert rendered_connect == f"connect-src {baseline_connect}".replace(
            "{base_url}", "https://journiv.example"
        )

    def test_testing_profile_emits_no_policy(self, monkeypatch):
        monkeypatch.setattr(settings, "map_style_url", "https://tiles.openfreemap.org/x")
        assert CSPConfig(CSPEnvironment.TESTING).get_csp_policy("https://j.example") == ""
