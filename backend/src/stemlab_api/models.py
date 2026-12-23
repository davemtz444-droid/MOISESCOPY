"""Modelos de dominio y contratos HTTP."""

from datetime import datetime
from enum import StrEnum
from typing import Literal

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


class JobStatus(StrEnum):
    QUEUED = "queued"
    PROCESSING = "processing"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class StemChoice(StrEnum):
    """Pistas que se pueden pedir. Lo no elegido va junto en `REST_STEM`."""

    VOCALS = "vocals"
    DRUMS = "drums"
    BASS = "bass"
    GUITAR = "guitar"
    PIANO = "piano"


REST_STEM = "other"


class SeparateRequest(BaseModel):
    stems: list[StemChoice] = Field(
        default=[StemChoice.VOCALS, StemChoice.DRUMS, StemChoice.BASS], min_length=1, max_length=5
    )


class Job(BaseModel):
    """Separación de una canción. Hay como máximo una por canción."""

    track_id: str = Field(exclude=True)
    owner_id: str = Field(exclude=True)
    status: JobStatus
    progress: float = 0
    attempts: int = Field(default=0, exclude=True)
    engine: str | None = None
    requested: list[str] = []
    stems: list[str] = []
    error: str | None = None
    created_at: datetime
    updated_at: datetime


class Key(BaseModel):
    tonic: int = Field(ge=0, lt=12)  # 0 es Do.
    mode: Literal["major", "minor"]


class Chord(BaseModel):
    """De `start` a `end` (sin incluirlo), en índices de `Harmony.beats`."""

    start: int
    end: int
    root: int = Field(ge=0, lt=12)
    quality: Literal["maj", "min", "7", "min7"]


class Harmony(BaseModel):
    beats: list[float]  # Segundos.
    meter: int
    downbeat: int  # Primer pulso que abre un compás.
    key: Key
    chords: list[Chord]


class HarmonyStatus(StrEnum):
    READY = "ready"
    FAILED = "failed"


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
    separation: Job | None = None
    # Estos dos, vacíos mientras no se han analizado.
    harmony: HarmonyStatus | None = None
    # Instrumentos reconocidos. Los de `StemChoice` se pueden separar; los demás solo se avisan.
    instruments: list[str] | None = None
    # Avance de 0 a 1 mientras se buscan; vacío si espera su turno.
    listening: float | None = None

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

    @property
    def harmony_key(self) -> str:
        return f"{self.prefix}/harmony.json"

    @property
    def stems_prefix(self) -> str:
        return f"{self.prefix}/stems"

    def stem_key(self, stem: str) -> str:
        return f"{self.prefix}/stems/{stem}.wav"

    def stem_waveform_key(self, stem: str) -> str:
        return f"{self.prefix}/stems/{stem}.json"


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


class Stem(BaseModel):
    name: str
    playback: SignedRequest
    download: SignedRequest
    waveform: Waveform


class MixChannel(BaseModel):
    gain: float = Field(ge=0, le=2, allow_inf_nan=False)
    pan: float = Field(default=0, ge=-1, le=1, allow_inf_nan=False)


class MixRequest(BaseModel):
    """Canales que suenan, con el solo y el mute ya aplicados, y ganancia del máster."""

    channels: dict[str, MixChannel] = Field(min_length=1, max_length=16)
    master: float = Field(default=1, ge=0, le=2, allow_inf_nan=False)


class MixExport(BaseModel):
    download: SignedRequest
    # Cuánto se bajó la mezcla entera para que no sature. 0 si no hizo falta.
    attenuation_db: float


class CreatedTrack(BaseModel):
    track: Track
    upload: SignedRequest


class Limits(BaseModel):
    extensions: list[str]
    max_upload_bytes: int
    max_duration_seconds: float
