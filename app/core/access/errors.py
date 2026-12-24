"""Access errors. They are HTTPExceptions, so a service can raise them and
the API answers with the right status and a machine-readable code, whatever
the endpoint's own error mapping does. Endpoints that catch ``Exception``
must re-raise ``AccessError`` first."""

from typing import Optional

from fastapi import HTTPException, status


class AccessError(HTTPException):
    """``detail`` is ``{"code": ..., "message": ...}``."""

    default_status = status.HTTP_403_FORBIDDEN
    default_code = "access_denied"
    default_message = "You don't have permission to do that"

    def __init__(
        self,
        message: Optional[str] = None,
        code: Optional[str] = None,
        *,
        extra: Optional[dict] = None,
    ) -> None:
        self.code = code or self.default_code
        self.message = message or self.default_message
        detail = {"code": self.code, "message": self.message, **(extra or {})}
        super().__init__(status_code=self.default_status, detail=detail)


class NotVisible(AccessError):
    """The content doesn't exist for this user (404): anything the caller
    can't see answers like a missing ID."""

    default_status = status.HTTP_404_NOT_FOUND
    default_code = "not_found"
    default_message = "Not found"


class AccessDenied(AccessError):
    """The caller can see it but may not do this (403)."""


class NotAllowedChange(AccessError):
    """The request asks for a change this caller may not make here (422),
    for example a co-editor changing an entry's media."""

    default_status = status.HTTP_422_UNPROCESSABLE_CONTENT
    default_code = "change_not_allowed"
    default_message = "That change isn't allowed"


class SharingBadRequest(AccessError):
    """A sharing request that can't apply (inviting yourself, the owner leaving...)."""

    default_status = status.HTTP_400_BAD_REQUEST
    default_code = "bad_request"
    default_message = "That can't be done in this journal"


class SharingConflict(AccessError):
    """The membership is already in that state (already a member or invited)."""

    default_status = status.HTTP_409_CONFLICT
    default_code = "conflict"
    default_message = "That has already happened"


class InvitationGone(AccessError):
    """The invitation was declined, cancelled, or the membership ended."""

    default_status = status.HTTP_410_GONE
    default_code = "invitation_gone"
    default_message = "This invitation is no longer open"
