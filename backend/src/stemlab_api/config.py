"""Configuración leída del entorno (prefijo STEMLAB_)."""

import secrets
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="STEMLAB_", env_file=".env", extra="ignore")

    environment: Literal["local", "production"] = "local"
    # Único modo implementado. "firebase" se añade en la Fase 5.
    auth_mode: Literal["local"] = "local"
    data_dir: Path = Path("./data")
    signing_secret: SecretStr = Field(
        default_factory=lambda: SecretStr(secrets.token_urlsafe(48)), validate_default=True
    )

    allowed_hosts: list[str] = ["localhost", "127.0.0.1"]

    max_upload_bytes: int = 200 * 1024 * 1024
    min_duration_seconds: float = 1.0
    max_duration_seconds: float = 15 * 60
    upload_url_ttl_seconds: int = 60 * 60
    playback_url_ttl_seconds: int = 60 * 60
    # Las cargas que nunca se completan se borran al arrancar pasado este plazo.
    stale_upload_seconds: int = 24 * 60 * 60

    @field_validator("signing_secret", mode="before")
    @classmethod
    def _random_when_blank(cls, value: object) -> object:
        return secrets.token_urlsafe(48) if value == "" else value

    @field_validator("signing_secret")
    @classmethod
    def _long_enough(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value()) < 32:
            raise ValueError("STEMLAB_SIGNING_SECRET debe tener al menos 32 caracteres")
        return value

    @model_validator(mode="after")
    def _no_local_auth_in_production(self) -> Self:
        if self.environment == "production" and self.auth_mode == "local":
            raise ValueError(
                "La autenticación local no verifica identidad y no puede usarse en producción. "
                "Firebase Authentication se integra en la Fase 5."
            )
        return self
