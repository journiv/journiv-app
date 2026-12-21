from app.core.exceptions import JournivAppException


class NotVisible(JournivAppException):
    """The journal or its content doesn't exist for this user (404).

    Used for anything the caller can't see, so a hidden ID looks the same
    as a missing one.
    """


class AccessDenied(JournivAppException):
    """The caller can see the journal but may not do this (403)."""

    def __init__(self, message: str = "You don't have permission to do that", code: str = "access_denied"):
        super().__init__(message)
        self.code = code
