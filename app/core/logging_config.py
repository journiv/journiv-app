"""
Simple logging configuration.
"""
import logging
import logging.handlers
from enum import Enum
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qsl, quote_plus, urlsplit, urlunsplit


class LogCategory(str, Enum):
    """Enumeration for standardized log categories."""
    APP = "app"
    REQUEST = "app.request"
    USER_ACTIONS = "app.user_actions"
    API_REQUESTS = "app.api_requests"
    FILE_UPLOADS = "app.file_uploads"
    ERRORS = "app.errors"
    DB = "app.db"
    SECURITY = "app.security"
    PLUS = "app.plus"
    EXPORT = "app.export"
    API = "app.api"


DEFAULT_LOG_LEVEL = logging.INFO

# Fields that should be masked in logs
SENSITIVE_FIELDS = {
    'password',
    'currentpassword',
    'newpassword',
    'confirmpassword',
    'token',
    'accesstoken',
    'refreshtoken',
    'authorization',
    'secret',
    'secret_key',
    'secretkey',
    'api_key',
    'apikey',
    'database_url',
    'databaseurl',
    'postgres_password',
    'postgrespassword',
    'redis_url',
    'redisurl',
    'celery_broker_url',
    'celerybrokerurl',
    'oidc_client_secret',
    'oidcclientsecret',
}

_SENSITIVE_URL_QUERY_KEYS = (
    'password',
    'passwd',
    'token',
    'secret',
    'api_key',
    'apikey',
    'ticket',
    'auth',
    'credential',
    'sig',
)


def _sanitize_url_string(url: str) -> str:
    """Mask userinfo passwords and sensitive query parameters in a URL string."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return url

    if not parts.scheme or not parts.netloc:
        return url

    safe_netloc = parts.netloc
    if '@' in safe_netloc:
        user_pass, host_part = safe_netloc.rsplit('@', 1)
        if ':' in user_pass:
            user, _ = user_pass.split(':', 1)
            safe_netloc = f"{user}:***@{host_part}"
        else:
            safe_netloc = f"{user_pass}@{host_part}"

    safe_query = parts.query
    if parts.query:
        masked_pairs = []
        query_changed = False
        for key, value in parse_qsl(parts.query, keep_blank_values=True):
            key_lower = key.lower()
            if any(sensitive in key_lower for sensitive in _SENSITIVE_URL_QUERY_KEYS):
                masked_pairs.append(f"{quote_plus(key)}=***")
                query_changed = True
            else:
                masked_pairs.append(f"{quote_plus(key)}={quote_plus(value)}")
        if query_changed:
            safe_query = "&".join(masked_pairs)

    return urlunsplit((parts.scheme, safe_netloc, parts.path, safe_query, parts.fragment))


def redact_coordinates(latitude: Optional[float] = None, longitude: Optional[float] = None) -> Optional[dict]:
    """
    Redact precise coordinates by rounding to coarse geo-bin.

    Rounds coordinates to 1 decimal place (~11km precision) to provide
    general location without precise coordinates.

    Args:
        latitude: Latitude coordinate (must be in range -90 to 90)
        longitude: Longitude coordinate (must be in range -180 to 180)

    Returns:
        Dictionary with redacted coordinates (or None if not provided or invalid)
    """
    result = {}

    if latitude is not None:
        if -90 <= latitude <= 90:
            result['latitude_approx'] = round(latitude, 1)
        else:
            log_warning(f"Invalid latitude value {latitude} (must be between -90 and 90), omitting from log")

    if longitude is not None:
        if -180 <= longitude <= 180:
            result['longitude_approx'] = round(longitude, 1)
        else:
            log_warning(f"Invalid longitude value {longitude} (must be between -180 and 180), omitting from log")

    return result if result else None


def _sanitize_data(data):
    """
    Sanitize data to mask sensitive fields, similar to frontend _sanitizeData.

    Recursively processes dictionaries, lists, and strings to mask sensitive information.
    For URLs, attempts to mask credentials in connection strings.

    Args:
        data: Data to sanitize (dict, list, str, or any other type)

    Returns:
        Sanitized version of the data with sensitive fields masked
    """
    if data is None:
        return data

    if isinstance(data, dict):
        sanitized = {}
        for key, value in data.items():
            key_lower = str(key).lower()
            # Check if key matches any sensitive field (case-insensitive)
            if any(sensitive in key_lower for sensitive in SENSITIVE_FIELDS):
                sanitized[key] = '***MASKED***'
            else:
                sanitized[key] = _sanitize_data(value)
        return sanitized

    if isinstance(data, list):
        return [_sanitize_data(item) for item in data]

    if isinstance(data, str):
        # Check if it's a URL with credentials in userinfo or query parameters
        if '://' in data:
            return _sanitize_url_string(data)

        # Check if the entire string looks like a sensitive value
        # (e.g., long random strings that might be tokens)
        if len(data) > 32 and all(c.isalnum() or c in '-_' for c in data):
            # Might be a token/secret, but don't mask short strings or normal text
            # Only mask if it's a very long alphanumeric string
            if len(data) > 64:
                return '***MASKED***'

        return data

    # For other types, return as-is
    return data


def _resolve_log_level(level_value, default=DEFAULT_LOG_LEVEL):
    """Resolve string/integer log level inputs to a logging level."""
    def _parse_level(value):
        if isinstance(value, int):
            return value
        if isinstance(value, str):
            candidate = value.strip()
            if not candidate:
                raise ValueError
            if candidate.isdigit():
                return int(candidate)
            level = logging.getLevelName(candidate.upper())
            if isinstance(level, int):
                return level
        raise ValueError

    if isinstance(level_value, str):
        try:
            return _parse_level(level_value), False
        except ValueError:
            return default, True
    try:
        return _parse_level(level_value), False
    except ValueError:
        return default, True


def _get_settings():
    """Lazy import to avoid circular dependency with config module."""
    from app.core.config import settings  # local import to break circular dependency
    return settings


def setup_logging():
    """Setup logging configuration."""
    settings = _get_settings()
    # Create logs directory

    log_dir = Path(settings.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)

    # Clear existing handlers
    root_logger = logging.getLogger()
    for handler in root_logger.handlers[:]:
        root_logger.removeHandler(handler)
        handler.close()

    resolved_level, used_default_level = _resolve_log_level(settings.log_level)

    # Create formatter
    formatter = logging.Formatter(
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S"
    )

    # Console handler (for Docker)
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    console_handler.setLevel(resolved_level)

    # File handler (for local inspection)
    file_handler = logging.handlers.RotatingFileHandler(
        log_dir / "app.log",
        maxBytes=10 * 1024 * 1024,  # 10MB
        backupCount=5,
        encoding='utf-8'
    )
    file_handler.setFormatter(formatter)
    file_handler.setLevel(resolved_level)

    # Configure root logger
    root_logger.setLevel(resolved_level)
    root_logger.addHandler(console_handler)
    root_logger.addHandler(file_handler)

    # Configure specific loggers
    logging.getLogger(LogCategory.APP).setLevel(resolved_level)
    logging.getLogger(LogCategory.DB).setLevel(logging.INFO)
    logging.getLogger(LogCategory.SECURITY).setLevel(logging.INFO)

    # SQLAlchemy logging (Safety guard: Only allow in dev/debug mode to avoid leaking parameters)
    if settings.log_sql_requests and settings.environment != "production" and settings.debug:
        logging.getLogger("sqlalchemy.engine").setLevel(logging.INFO)
    elif settings.log_sql_requests:
        log_warning("SQL request logging requested but disabled: only allowed in non-production debug environments.")

    # Reduce noise from third-party libraries
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    logging.getLogger("uvicorn.error").setLevel(logging.WARNING)
    logging.getLogger("fastapi").setLevel(logging.WARNING)

    # Log configuration
    if used_default_level:
        log_warning(
            f"Invalid log level '{settings.log_level}' in configuration, falling back to INFO"
        )
    log_info(
        f"Logging configured - Level: {logging.getLevelName(resolved_level)}"
    )
    log_info("Console logging: Enabled")
    log_info(f"File logging: {log_dir / 'app.log'}")


def get_request_logger():
    """
    Get a logger for request-specific logging.
    """
    from app.middleware.request_logging import RequestContextLogger
    return RequestContextLogger(LogCategory.REQUEST)


def _log_with_context(logger: logging.Logger, level: int, message: str, request_id: Optional[str] = None, exc_info: bool = False, **kwargs):
    """Internal helper to format logs with an optional request ID and extra context.

    Args:
        logger: Logger instance to use
        level: Logging level
        message: Log message
        request_id: Optional request ID for context
        exc_info: Whether to include exception traceback
        **kwargs: Additional context to append to message (e.g., media_id, user_id)
                   Sensitive fields will be automatically masked
    """
    # Build the log message with request ID
    log_message = f"[{request_id}] {message}" if request_id else message

    # Append any extra context to the message (with sanitization)
    if kwargs:
        sanitized_kwargs = _sanitize_data(kwargs)
        extra_context = ", ".join(f"{k}={v}" for k, v in sanitized_kwargs.items())
        log_message = f"{log_message} ({extra_context})"

    # Call logger with only supported parameters
    logger.log(level, log_message, exc_info=exc_info)


def log_user_action(user_email: str, action: str, request_id: Optional[str] = None, **kwargs):
    """Log user actions with request ID."""
    logger = logging.getLogger(LogCategory.USER_ACTIONS)
    message = f"User {user_email} {action}"
    _log_with_context(logger, logging.INFO, message, request_id, **kwargs)


def log_api_request(method: str, path: str, status_code: int, duration_ms: float, request_id: Optional[str] = None, user_email: Optional[str] = None):
    """Log API requests with request ID."""
    logger = logging.getLogger(LogCategory.API_REQUESTS)
    user_info = f" (user: {user_email})" if user_email else ""
    message = f"{method} {path} - {status_code} - {duration_ms}ms{user_info}"
    _log_with_context(logger, logging.INFO, message, request_id)


def log_file_upload(filename: str, file_size: int, success: bool, request_id: Optional[str] = None, user_email: Optional[str] = None):
    """Log file uploads with request ID."""
    logger = logging.getLogger(LogCategory.FILE_UPLOADS)
    status = "successful" if success else "failed"
    user_info = f" (user: {user_email})" if user_email else ""
    message = f"File upload {status}: {filename} ({file_size} bytes){user_info}"
    _log_with_context(logger, logging.INFO, message, request_id)


def log_info(message: str, request_id: Optional[str] = None, **kwargs):
    """Log info messages with request ID."""
    logger = logging.getLogger(LogCategory.APP)
    _log_with_context(logger, logging.INFO, message, request_id, **kwargs)


def log_debug(message: str, request_id: Optional[str] = None, **kwargs):
    """Log debug messages with request ID."""
    logger = logging.getLogger(LogCategory.APP)
    _log_with_context(logger, logging.DEBUG, message, request_id, **kwargs)


def log_warning(
    message_or_error: Exception | str,
    message: Optional[str] = None,
    request_id: Optional[str] = None,
    **kwargs
):
    """Log warning messages with request ID.

    Args:
        message_or_error: Exception object or warning message string
        message: Optional override for the log message
        request_id: Optional request ID for context
        **kwargs: Additional context (e.g., media_id, user_id)
    """
    logger = logging.getLogger(LogCategory.APP)
    if isinstance(message_or_error, Exception):
        log_message = message or str(message_or_error)
        exc_info = True
    else:
        log_message = message or message_or_error
        exc_info = False
    _log_with_context(logger, logging.WARNING, log_message, request_id, exc_info=exc_info, **kwargs)


def log_error(
    error: Exception | str,
    *,
    message: Optional[str] = None,
    request_id: Optional[str] = None,
    user_email: Optional[str] = None,
    **kwargs
):
    """Log errors with request ID.

    Args:
        error: Exception object or error message string
        message: Optional override for the log message (keyword-only)
        request_id: Optional request ID for context
        user_email: Optional user email for context
        **kwargs: Additional context (e.g., media_id, user_id)
    """
    logger = logging.getLogger(LogCategory.ERRORS)
    user_info = f" (user: {user_email})" if user_email else ""
    if message:
        log_message = f"{message}: {str(error)}{user_info}"
    else:
        log_message = f"Error: {str(error)}{user_info}"
    # exc_info should only be True if we have an actual Exception,
    # unless explicitly provided in kwargs (which we must pop to avoid multiple values error)
    explicit_exc_info = kwargs.pop('exc_info', None)
    if explicit_exc_info is not None:
        exc_info = explicit_exc_info
    else:
        exc_info = isinstance(error, Exception)

    _log_with_context(logger, logging.ERROR, log_message, request_id, exc_info=exc_info, **kwargs)
