"""
Unit tests for app.core.config module, specifically testing DB_DRIVER validation.
"""
import pytest
from pydantic import ValidationError
from sqlalchemy.engine import make_url

from app.core.config import DEFAULT_SQLITE_URL, Settings


def make_settings(**kwargs):
    """Create Settings without loading values from .env or environment."""
    return Settings(_env_file=None, **kwargs)


class TestCookieAuthHttpSafety:
    """Test explicit opt-in requirements for credentialed browser HTTP."""

    base_settings = {
        "allow_insecure_cookie_auth_over_http": False,
        "secret_key": "test-secret-key-for-testing-only-32-chars",
        "db_driver": "sqlite",
        "database_url": DEFAULT_SQLITE_URL,
    }

    @pytest.mark.parametrize("domain_name", ["localhost", "127.0.0.1:8000", "[::1]:8000"])
    def test_loopback_http_is_allowed_without_opt_in(self, domain_name):
        settings = make_settings(
            **self.base_settings,
            environment="production",
            domain_name=domain_name,
            domain_scheme="http",
        )

        assert settings.allow_insecure_cookie_auth_over_http is False

    def test_lan_http_is_rejected_without_opt_in(self):
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                **self.base_settings,
                environment="production",
                domain_name="192.168.1.10:8000",
                domain_scheme="http",
            )

        assert "ALLOW_INSECURE_COOKIE_AUTH_OVER_HTTP=true" in str(exc_info.value)

    def test_production_http_without_domain_is_rejected_without_opt_in(self):
        with pytest.raises(ValidationError):
            make_settings(
                **self.base_settings,
                environment="production",
                domain_name="",
                domain_scheme="http",
            )

    def test_lan_http_opt_in_logs_strong_warning(self, caplog):
        with caplog.at_level("CRITICAL"):
            settings = make_settings(
                **(self.base_settings | {"allow_insecure_cookie_auth_over_http": True}),
                environment="production",
                domain_name="192.168.1.10:8000",
                domain_scheme="http",
            )

        assert settings.allow_insecure_cookie_auth_over_http is True
        assert "passwords and refresh cookies" in caplog.text

    def test_https_is_allowed_without_opt_in(self):
        settings = make_settings(
            **self.base_settings,
            environment="production",
            domain_name="journiv.example.com",
            domain_scheme="https",
        )

        assert settings.allow_insecure_cookie_auth_over_http is False


class TestProductionRedisWarning:
    base_settings = {
        "secret_key": "test-secret-key-for-testing-only-32-chars",
        "db_driver": "sqlite",
        "database_url": DEFAULT_SQLITE_URL,
        "domain_scheme": "https",
    }

    @pytest.mark.parametrize("redis_url", [None, "   "])
    def test_missing_redis_warns_with_explicit_celery_urls(self, caplog, redis_url):
        with caplog.at_level("WARNING", logger="app.core.config"):
            settings = make_settings(
                **self.base_settings,
                environment="production",
                redis_url=redis_url,
                celery_broker_url="redis://broker:6379/0",
                celery_result_backend="redis://broker:6379/0",
            )

        assert settings.celery_broker_url == "redis://broker:6379/0"
        assert "REDIS_URL not configured" in caplog.text
        assert "CELERY_BROKER_URL not configured" not in caplog.text

    def test_redis_url_populates_celery_urls_without_warning(self, caplog):
        with caplog.at_level("WARNING", logger="app.core.config"):
            settings = make_settings(
                **self.base_settings,
                environment="production",
                redis_url="redis://broker:6379/0",
                celery_broker_url=None,
                celery_result_backend=None,
            )

        assert settings.celery_broker_url == "redis://broker:6379/0"
        assert settings.celery_result_backend == "redis://broker:6379/0"
        assert "REDIS_URL not configured" not in caplog.text
        assert "CELERY_BROKER_URL not configured" not in caplog.text

    def test_missing_broker_still_warns(self, caplog):
        with caplog.at_level("WARNING", logger="app.core.config"):
            settings = make_settings(
                **self.base_settings,
                environment="production",
                redis_url=None,
                celery_broker_url=None,
                celery_result_backend="redis://broker:6379/0",
            )

        assert settings.celery_broker_url is None
        assert "CELERY_BROKER_URL not configured" in caplog.text
        assert "REDIS_URL not configured" in caplog.text


class TestDBDriverValidation:
    """Test DB_DRIVER field validation and requirements."""

    def test_db_driver_defaults_to_sqlite(self):
        """Test that DB_DRIVER defaults to 'sqlite' when not specified."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            database_url=DEFAULT_SQLITE_URL,
        )
        assert settings.db_driver == "sqlite"

    def test_db_driver_accepts_sqlite(self):
        """Test that DB_DRIVER accepts 'sqlite' value."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
        )
        assert settings.db_driver == "sqlite"

    def test_db_driver_accepts_postgres(self):
        """Test that DB_DRIVER accepts 'postgres' value."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            postgres_password="test-password",
        )
        assert settings.db_driver == "postgres"

    def test_db_driver_case_insensitive(self):
        """Test that DB_DRIVER is case-insensitive."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="POSTGRES",
            postgres_password="test-password",
        )
        assert settings.db_driver == "postgres"

    def test_db_driver_rejects_invalid_value(self):
        """Test that DB_DRIVER rejects invalid values."""
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="mysql",
            )
        assert "DB_DRIVER must be either 'sqlite' or 'postgres'" in str(exc_info.value)

    def test_postgres_requires_password_or_url(self):
        """Test that DB_DRIVER=postgres requires either POSTGRES_PASSWORD or postgres DATABASE_URL."""
        # Should fail without password or postgres URL
        # Explicitly set postgres_password to None to override any environment variables
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="postgres",
                database_url=DEFAULT_SQLITE_URL,  # SQLite URL, not postgres
                postgres_password=None,  # Explicitly None to override env vars
            )
        assert "DB_DRIVER=postgres requires either DATABASE_URL" in str(exc_info.value)

    def test_postgres_with_password_succeeds(self):
        """Test that DB_DRIVER=postgres succeeds when POSTGRES_PASSWORD is provided."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            postgres_password="test-password",
        )
        assert settings.db_driver == "postgres"
        assert settings.postgres_password == "test-password"

    def test_postgres_with_database_url_postgresql_succeeds(self):
        """Test that DB_DRIVER=postgres succeeds when DATABASE_URL is a postgresql:// URL."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            database_url="postgresql://user:password@localhost:5432/journiv",
            postgres_password=None,  # Explicitly None to use DATABASE_URL instead
        )
        assert settings.db_driver == "postgres"
        assert settings.database_url.startswith("postgresql://")
        assert settings.effective_database_url.startswith("postgresql://")

    def test_postgres_with_database_url_postgres_scheme_succeeds(self):
        """Test that DB_DRIVER=postgres succeeds with 'postgres://' URL scheme."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            database_url="postgres://user:password@localhost:5432/journiv",
            postgres_password=None,  # Explicitly None to use DATABASE_URL instead
        )
        assert settings.db_driver == "postgres"
        assert settings.database_url.startswith("postgres://")
        assert settings.effective_database_url.startswith("postgres://")

    def test_postgres_with_database_url_succeeds(self):
        """Test that DB_DRIVER=postgres succeeds when DATABASE_URL is a postgres URL."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            database_url="postgresql://user:password@localhost:5432/journiv",
            postgres_password=None,  # Explicitly None to use DATABASE_URL instead
        )
        assert settings.db_driver == "postgres"
        assert settings.database_url.startswith("postgresql://")
        assert settings.effective_database_url.startswith("postgresql://")

    def test_postgres_rejects_empty_password(self):
        """Test that DB_DRIVER=postgres rejects empty POSTGRES_PASSWORD."""
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="postgres",
                postgres_password="",  # Empty password
            )
        assert "POSTGRES_PASSWORD cannot be empty" in str(exc_info.value)

    def test_postgres_rejects_whitespace_only_password(self):
        """Test that DB_DRIVER=postgres rejects whitespace-only POSTGRES_PASSWORD."""
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="postgres",
                postgres_password="   ",  # Whitespace only
            )
        assert "POSTGRES_PASSWORD cannot be empty" in str(exc_info.value)

    def test_sqlite_works_without_postgres_config(self):
        """Test that DB_DRIVER=sqlite works without any postgres configuration."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
        )
        assert settings.db_driver == "sqlite"
        assert settings.database_url == DEFAULT_SQLITE_URL

    def test_postgres_with_password_uses_defaults(self):
        """Test that DB_DRIVER=postgres with password uses defaults for host, user, db."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            postgres_password="test-password",
            environment="development",
        )
        assert settings.db_driver == "postgres"
        assert settings.postgres_password == "test-password"
        # Check that effective_database_url is constructed with defaults
        effective_url = settings.effective_database_url
        assert effective_url.startswith("postgresql://")
        assert "postgres" in effective_url  # default host
        assert "journiv" in effective_url  # default user
        assert "journiv_dev" in effective_url  # default db for development

    def test_postgres_with_password_production_defaults(self):
        """Test that DB_DRIVER=postgres with password uses production defaults."""
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            postgres_password="test-password",
            environment="production",
            domain_scheme="https",
        )
        assert settings.db_driver == "postgres"
        effective_url = settings.effective_database_url
        assert "journiv_prod" in effective_url  # default db for production

    def test_postgres_validates_effective_url_is_postgres(self):
        """Test that DB_DRIVER=postgres validates effective URL is actually PostgreSQL."""
        # This should pass - postgres_password will make effective URL postgres
        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="postgres",
            postgres_password="test-password",
        )
        assert settings.db_driver == "postgres"
        assert settings.effective_database_url.startswith("postgresql://")

    def test_url_sanitization_in_error_messages(self):
        """Test that database URLs with credentials are sanitized to prevent password exposure."""
        # Test PostgreSQL URL with password - password should be masked
        postgres_url = "postgresql://user:secretpassword123@localhost:5432/dbname"
        sanitized = Settings._sanitize_url(postgres_url)

        # Verify password is not exposed
        assert "secretpassword123" not in sanitized, "Password exposed in sanitized URL!"
        # Verify URL is sanitized (should contain *** or similar)
        assert "***" in sanitized, f"URL not sanitized! Got: {sanitized}"

        # Test SQLite URL - should remain unchanged (no credentials to mask)
        sqlite_url = "sqlite:////data/journiv.db"
        sanitized_sqlite = Settings._sanitize_url(sqlite_url)
        assert sqlite_url == sanitized_sqlite, "SQLite URL should not be modified"

    def test_postgres_rejects_both_password_and_database_url(self):
        """Test that DB_DRIVER=postgres fails when both POSTGRES_PASSWORD and DATABASE_URL (postgres) are set."""
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="postgres",
                postgres_password="test-password",
                database_url="postgresql://user:password@localhost:5432/journiv",
            )
        error_message = str(exc_info.value)
        assert "Cannot specify both POSTGRES_PASSWORD and DATABASE_URL" in error_message

    def test_postgres_requires_either_password_or_database_url(self):
        """Test that DB_DRIVER=postgres requires either POSTGRES_PASSWORD or DATABASE_URL (postgres)."""
        # This test already exists as test_postgres_requires_password_or_url, but let's verify it still works
        with pytest.raises(ValidationError) as exc_info:
            make_settings(
                secret_key="test-secret-key-for-testing-only-32-chars",
                db_driver="postgres",
                database_url=DEFAULT_SQLITE_URL,  # SQLite URL, not postgres
                postgres_password=None,  # Explicitly None to override env vars
            )
        assert "DB_DRIVER=postgres requires either DATABASE_URL" in str(exc_info.value)


class TestEnvListParsing:
    """Test parsing list-like settings from environment variables."""

    def test_allowed_media_types_empty_env_uses_defaults(self, monkeypatch):
        monkeypatch.setenv("ALLOWED_MEDIA_TYPES", "")

        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
        )

        assert "image/jpeg" in settings.allowed_media_types
        assert len(settings.allowed_media_types) > 5

    def test_allowed_media_types_csv_env_parses(self, monkeypatch):
        monkeypatch.setenv("ALLOWED_MEDIA_TYPES", "image/jpeg,image/png")

        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
        )

        assert settings.allowed_media_types == ["image/jpeg", "image/png"]

    def test_cors_origins_json_env_parses(self, monkeypatch):
        monkeypatch.setenv("CORS_ORIGINS", '["https://example.com","https://app.example.com"]')

        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
            enable_cors=True,
        )

        assert settings.cors_origins == ["https://example.com", "https://app.example.com"]

    def test_cors_origins_csv_env_parses(self, monkeypatch):
        monkeypatch.setenv("CORS_ORIGINS", "https://example.com,https://app.example.com")

        settings = make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
            enable_cors=True,
        )

        assert settings.cors_origins == ["https://example.com", "https://app.example.com"]


class TestPostgresCredentials:
    """Any POSTGRES_USER and POSTGRES_PASSWORD must survive being put in a URL."""

    @pytest.mark.parametrize("value", ["p@ss", "a:b/c?d#e", "100%", "p%40ss", "a b+c", "pässword"])
    def test_special_characters_are_kept(self, value):
        settings = Settings(
            _env_file=None,
            secret_key="x" * 32,
            domain_name="localhost",
            db_driver="postgres",
            database_url=DEFAULT_SQLITE_URL,
            postgres_user=value,
            postgres_password=value,
            postgres_host="db.example",
            postgres_db="journiv",
        )

        url = make_url(settings.effective_database_url)

        assert (url.username, url.password) == (value, value)
        assert (url.host, url.port, url.database) == ("db.example", 5432, "journiv")


class TestMapStyleUrl:
    """MAP_STYLE_URL / MAP_STYLE_URL_DARK for the Atlas basemap."""

    @pytest.fixture(autouse=True)
    def _no_exported_values(self, monkeypatch):
        monkeypatch.delenv("MAP_STYLE_URL", raising=False)
        monkeypatch.delenv("MAP_STYLE_URL_DARK", raising=False)

    def _make(self, **kwargs):
        return make_settings(
            secret_key="test-secret-key-for-testing-only-32-chars",
            db_driver="sqlite",
            database_url=DEFAULT_SQLITE_URL,
            **kwargs,
        )

    def test_defaults(self):
        settings = self._make()
        assert settings.map_style_url == (
            "https://tiles.openfreemap.org/styles/liberty"
        )
        assert settings.map_style_url_dark is None

    def test_override_both(self):
        settings = self._make(
            map_style_url="https://maps.internal.lan/styles/day.json",
            map_style_url_dark="https://maps.internal.lan/styles/night.json",
        )
        assert settings.map_style_url == "https://maps.internal.lan/styles/day.json"
        assert settings.map_style_url_dark == (
            "https://maps.internal.lan/styles/night.json"
        )

    def test_blank_light_falls_back_to_default(self):
        settings = self._make(map_style_url="   ")
        assert settings.map_style_url == (
            "https://tiles.openfreemap.org/styles/liberty"
        )

    def test_network_path_url_gets_https_and_a_path_is_kept(self):
        settings = self._make(
            map_style_url="//maps.example.com/style.json",
            map_style_url_dark="/static/night.json",
        )
        assert settings.map_style_url == "https://maps.example.com/style.json"
        assert settings.map_style_url_dark == "/static/night.json"

    def test_blank_dark_is_none(self):
        settings = self._make(map_style_url_dark="  ")
        assert settings.map_style_url_dark is None

    def test_whitespace_is_trimmed(self):
        settings = self._make(map_style_url="  https://x.example/s.json \n")
        assert settings.map_style_url == "https://x.example/s.json"
