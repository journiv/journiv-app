"""
Authentication schemas.
"""
from typing import Optional

from pydantic import BaseModel, Field, field_validator, validator

from app.schemas.user import validate_new_password_strength


class Token(BaseModel):
    """
    Token response schema.

    refresh_token is optional - only included during login, not during token refresh.
    This ensures refresh tokens eventually expire and require re-login.
    """
    access_token: str
    refresh_token: Optional[str] = None
    token_type: str = "bearer"


class LoginResponse(BaseModel):
    """Login response schema with tokens and user info."""
    access_token: str
    refresh_token: Optional[str] = None
    token_type: str = "bearer"
    user: dict


class OidcTicketExchangeRequest(BaseModel):
    """One-time ticket returned to the SPA after an OIDC callback."""

    # Missing/blank/non-string -> 422 (request validation); a well-formed but
    # unknown or expired ticket -> 400, raised by the endpoint itself.
    ticket: str = Field(min_length=1)
    # Mobile sign-ins only: the PKCE verifier whose S256 hash the app sent to
    # /oidc/login as app_challenge.
    app_verifier: Optional[str] = None


class PasswordChangeRequest(BaseModel):
    """Change your own password and stay signed in on this device."""

    current_password: str = Field(min_length=1)
    new_password: str

    @field_validator("new_password")
    @classmethod
    def validate_new_password(cls, v: str) -> str:
        return validate_new_password_strength(v)


class TokenData(BaseModel):
    """Token data schema."""
    user_id: Optional[str] = None


class UserCreate(BaseModel):
    """User creation schema."""
    email: str
    password: str
    name: str

    @validator('email')
    def validate_email(cls, v):
        if v and '@' not in v:
            raise ValueError('Invalid email address')
        return v.lower().strip() if v else v

    @validator('name')
    def validate_name(cls, v):
        if not v or len(v.strip()) == 0:
            raise ValueError('Name cannot be empty')
        return v.strip()


class UserLogin(BaseModel):
    """User login schema."""
    email: str
    password: str

    @validator('email')
    def validate_email(cls, v):
        if v and '@' not in v:
            raise ValueError('Invalid email address')
        return v.lower().strip() if v else v


class TokenRefresh(BaseModel):
    """Token refresh schema.

    refresh_token is optional so a PWA client can rely on the
    `journiv_refresh` HttpOnly cookie instead of a request body; the Flutter
    client at /legacy/ still supplies it in the body.
    """
    refresh_token: Optional[str] = None
