"""Modelos de dominio y contratos HTTP."""

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, Field


class TrackStatus(StrEnum):
    UPLOADING = "uploading"
    ANALYZING = "analyzing"
    READY = "ready"


class AudioInfo(BaseModel):
    format: str
    codec: str
    duration_seconds: float
    sample_rate: int
    channels: int


class Track(BaseModel):
    id: str
    owner_id: str = Field(exclude=True)
    title: str
    extension: str = Field(exclude=True)
    size_bytes: int
    status: TrackStatus
    created_at: datetime
    updated_at: datetime
    audio: AudioInfo | None = None

    # Todo objeto cuelga del propietario: las reglas de acceso en la nube
    # pueden aplicarse por prefijo.
    @property
    def prefix(self) -> str:
        return f"users/{self.owner_id}/tracks/{self.id}"

    @property
    def source_key(self) -> str:
        return f"{self.prefix}/source{self.extension}"

    @property
    def waveform_key(self) -> str:
        return f"{self.prefix}/waveform.json"


class Waveform(BaseModel):
    """Amplitudes 0..1 repartidas de forma uniforme a lo largo de la canción."""

    peak: list[float]
    rms: list[float]


class CreateTrack(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(gt=0)


class SignedRequest(BaseModel):
    method: str
    url: str
    headers: dict[str, str] = {}
    expires_at: datetime


class CreatedTrack(BaseModel):
    track: Track
    upload: SignedRequest


class Limits(BaseModel):
    extensions: list[str]
    max_upload_bytes: int
    max_duration_seconds: float
