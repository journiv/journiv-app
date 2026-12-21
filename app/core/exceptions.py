"""
Custom application exceptions.
"""

class JournivAppException(Exception):
    """Base exception for the journal app."""
    pass


class UserNotFoundError(JournivAppException):
    """Raised when a user is not found."""
    pass


class UserAlreadyExistsError(JournivAppException):
    """Raised when a user already exists."""
    pass


class InvalidCredentialsError(JournivAppException):
    """Raised when credentials are invalid."""
    pass


class JournalNotFoundError(JournivAppException):
    """Raised when a journal is not found."""
    pass


class EntryNotFoundError(JournivAppException):
    """Raised when an entry is not found."""
    pass


class MoodNotFoundError(JournivAppException):
    """Raised when a mood is not found."""
    pass


class MoodAlreadyExistsError(JournivAppException):
    """Raised when a mood already exists."""
    pass


class PromptNotFoundError(JournivAppException):
    """Raised when a prompt is not found."""
    pass


class MediaNotFoundError(JournivAppException):
    """Raised when a media file is not found."""
    pass


class FileTooLargeError(JournivAppException):
    """Raised when uploaded file exceeds size limit."""
    pass


class InvalidFileTypeError(JournivAppException):
    """Raised when file type is not supported."""
    pass


class InvalidMediaTypeError(JournivAppException):
    """Raised when media type is invalid or unrecognized."""
    pass


class FileValidationError(JournivAppException):
    """Raised when file validation fails."""
    pass


class TagNotFoundError(JournivAppException):
    """Raised when a tag is not found."""
    pass


class UnauthorizedError(JournivAppException):
    """Raised when user is not authorized."""
    pass


class AccountInactiveError(UnauthorizedError):
    """Raised when a deactivated account tries to sign in."""
    pass


class UserSettingsNotFoundError(JournivAppException):
    """Raised when user settings are not found."""
    pass


class FileProcessingError(JournivAppException):
    """Raised when file processing fails."""
    pass


class TokenNotFoundError(JournivAppException):
    """Raised when a token is not found."""
    pass


class TokenAlreadyRevokedError(JournivAppException):
    """Raised when a token is already revoked."""
    pass


class ValidationError(JournivAppException):
    """Raised when validation fails."""
    pass


class EntryNotDraftError(JournivAppException):
    """Raised when a draft-only operation meets an entry that is published."""


class ConcurrentModificationError(JournivAppException):
    """Raised when an update is based on a version that is no longer current.

    A client that sends ``expected_updated_at`` is saying "I edited the version
    that looked like this". If the row has moved on since — another device, a
    second tab — writing anyway would silently discard whatever that other write
    said. The update is refused instead, and the caller is told, so the person
    doing the writing gets to decide.

    Clients that send nothing keep the previous last-write-wins behaviour.
    """

    def __init__(self, message: str, current_updated_at=None, last_edited_by_user_id=None):
        super().__init__(message)
        self.current_updated_at = current_updated_at
        # Who saved the version the caller didn't see (shared journals)
        self.last_edited_by_user_id = last_edited_by_user_id


class LicenseResetInstallIdMismatchError(JournivAppException):
    """Raised when license reset install_id does not match this instance."""
    pass


class LicenseResetEmailMismatchError(JournivAppException):
    """Raised when license reset email verification fails."""
    pass


class LicenseResetRateLimitedError(JournivAppException):
    """Raised when license reset is rate limited by upstream."""

    def __init__(self, retry_after: int):
        super().__init__("Rate limit exceeded")
        self.retry_after = retry_after


class LicenseServerUnavailableError(JournivAppException):
    """Raised when the Journiv Plus license server can't answer a license lookup.

    Distinct from "no license registered": the installed license is untouched,
    the answer is just unknown right now.
    """
