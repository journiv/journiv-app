"""Unit tests for UserSettings.temperature_unit preference."""

import pytest
from pydantic import ValidationError
from sqlmodel import Session, SQLModel, create_engine

from app.models.user import UserSettings
from app.schemas.user import UserCreate, UserSettingsResponse, UserSettingsUpdate
from app.services.user_service import UserService


def _make_session() -> Session:
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    return Session(engine)


def test_user_settings_temperature_unit_defaults_to_celsius():
    with _make_session() as session:
        service = UserService(session)
        user = service.create_user(
            UserCreate(
                email="weather@example.com",
                name="Weather Tester",
                password="Password123",
            )
        )
        settings = service.get_user_settings(str(user.id))
        assert settings.temperature_unit == "celsius"

        response = UserSettingsResponse.model_validate(settings, from_attributes=True)
        assert response.temperature_unit == "celsius"


def test_user_settings_temperature_unit_can_be_updated_to_fahrenheit():
    with _make_session() as session:
        service = UserService(session)
        user = service.create_user(
            UserCreate(
                email="fahrenheit@example.com",
                name="Fahrenheit Tester",
                password="Password123",
            )
        )
        updated = service.update_user_settings(
            str(user.id),
            UserSettingsUpdate(temperature_unit="fahrenheit"),
        )
        assert updated.temperature_unit == "fahrenheit"

        reloaded = service.get_user_settings(str(user.id))
        assert reloaded.temperature_unit == "fahrenheit"


def test_user_settings_temperature_unit_rejects_invalid_values():
    with pytest.raises(ValidationError):
        UserSettingsUpdate(temperature_unit="kelvin")

    with pytest.raises(ValidationError):
        UserSettings.model_validate({"user_id": "00000000-0000-0000-0000-000000000001", "temperature_unit": "kelvin"})
