"""Casos de uso de la biblioteca. No conoce HTTP ni el proveedor de almacenamiento."""

import logging
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from uuid import uuid4

from . import audio
from .auth import User
from .config import Settings
from .errors import AppError, Conflict, InvalidAudio, NotFound, TooLarge
from .models import (
    CreatedTrack,
    CreateTrack,
    JobStatus,
    Limits,
    SignedRequest,
    Stem,
    Track,
    TrackStatus,
    Waveform,
)
from .repository import JobQueue, TrackRepository
from .storage import Storage

logger = logging.getLogger(__name__)

# Mayor que los tiempos límite de FFmpeg juntos: pasado esto, el proceso murió.
_ANALYSIS_ABANDONED = timedelta(minutes=5)


class TrackService:
    def __init__(
        self, settings: Settings, storage: Storage, tracks: TrackRepository, jobs: JobQueue
    ):
        self._settings = settings
        self._storage = storage
        self._tracks = tracks
        self._jobs = jobs

    def limits(self) -> Limits:
        return Limits(
            extensions=list(audio.FORMATS),
            max_upload_bytes=self._settings.max_upload_bytes,
            max_duration_seconds=self._settings.max_duration_seconds,
        )

    def create(self, user: User, request: CreateTrack) -> CreatedTrack:
        # Algunos navegadores antiguos envían rutas de Windows.
        name = PurePosixPath(request.filename.replace("\\", "/"))
        extension = name.suffix.lower()
        if extension not in audio.FORMATS:
            raise InvalidAudio(
                "Formato no admitido. Usa un archivo WAV, MP3 o FLAC.", code="unsupported_format"
            )
        if request.size_bytes > self._settings.max_upload_bytes:
            limit = self._settings.max_upload_bytes / 1024**2
            raise TooLarge(f"El archivo supera el máximo de {limit:g} MB.")

        now = datetime.now(UTC)
        track = Track(
            id=uuid4().hex,
            owner_id=user.id,
            title=name.stem.strip() or "Sin título",
            extension=extension,
            size_bytes=request.size_bytes,
            status=TrackStatus.UPLOADING,
            created_at=now,
            updated_at=now,
        )
        self._tracks.add(track)
        upload = self._storage.sign_upload(
            track.source_key, track.size_bytes, self._settings.upload_url_ttl_seconds
        )
        return CreatedTrack(track=track, upload=upload)

    def complete(self, user: User, track_id: str) -> Track:
        """Valida el archivo subido y lo incorpora a la biblioteca. Se puede repetir."""
        track = self.get(user, track_id)
        if track.status is TrackStatus.READY:
            return track
        stored = self._storage.size(track.source_key)
        if stored is None:
            raise Conflict("El archivo todavía no se ha subido.", code="upload_missing")
        abandoned_before = datetime.now(UTC) - _ANALYSIS_ABANDONED
        if not self._tracks.claim_analysis(user.id, track_id, abandoned_before):
            raise Conflict("La canción ya se está analizando.", code="already_analyzing")

        try:
            if stored != track.size_bytes:
                raise InvalidAudio("La carga quedó incompleta. Vuelve a subir el archivo.")
            with self._storage.local_copy(track.source_key) as path:
                info, waveform = audio.analyze(
                    path,
                    track.extension,
                    min_seconds=self._settings.min_duration_seconds,
                    max_seconds=self._settings.max_duration_seconds,
                )
            self._storage.write(track.waveform_key, waveform.model_dump_json().encode())
        except InvalidAudio as error:
            logger.info("audio rechazado track=%s code=%s", track_id, error.code)
            self._remove(track)
            raise
        except Exception:
            self._tracks.release_analysis(user.id, track_id)
            raise

        if not self._tracks.finish_analysis(user.id, track_id, info):
            # Se eliminó durante el análisis: no dejar archivos huérfanos.
            self._storage.delete_prefix(track.prefix)
            raise NotFound("La canción se eliminó.")
        return self.get(user, track_id)

    def get(self, user: User, track_id: str) -> Track:
        track = self._tracks.get(user.id, track_id)
        if track is None:
            raise NotFound("No se encontró la canción.")
        return track

    def library(self, user: User) -> list[Track]:
        return self._tracks.list_ready(user.id)

    def waveform(self, user: User, track_id: str) -> Waveform:
        track = self._ready(user, track_id)
        return Waveform.model_validate_json(self._storage.read(track.waveform_key))

    def playback(self, user: User, track_id: str) -> SignedRequest:
        track = self._ready(user, track_id)
        return self._storage.sign_download(
            track.source_key, self._settings.playback_url_ttl_seconds
        )

    def separate(self, user: User, track_id: str) -> Track:
        """Encola la separación. Repetirlo no duplica el trabajo; tras un fallo, reintenta."""
        self._ready(user, track_id)
        self._jobs.enqueue(user.id, track_id)
        return self.get(user, track_id)

    def stems(self, user: User, track_id: str) -> list[Stem]:
        track = self._ready(user, track_id)
        if track.separation is None or track.separation.status is not JobStatus.SUCCEEDED:
            raise Conflict("La canción todavía no está separada.", code="not_separated")
        ttl = self._settings.playback_url_ttl_seconds
        return [
            Stem(
                name=name,
                playback=self._storage.sign_download(track.stem_key(name), ttl),
                download=self._storage.sign_download(
                    track.stem_key(name), ttl, f"{track.title} - {name}.wav"
                ),
                waveform=Waveform.model_validate_json(
                    self._storage.read(track.stem_waveform_key(name))
                ),
            )
            for name in track.separation.stems
        ]

    def delete(self, user: User, track_id: str) -> None:
        """Idempotente: borrar lo que ya no existe (o no es suyo) no hace nada."""
        if track := self._tracks.get(user.id, track_id):
            self._remove(track)

    def purge_stale_uploads(self) -> int:
        before = datetime.now(UTC) - timedelta(seconds=self._settings.stale_upload_seconds)
        stale = self._tracks.list_unfinished(before)
        for track in stale:
            self._remove(track)
        return len(stale)

    def _ready(self, user: User, track_id: str) -> Track:
        track = self.get(user, track_id)
        if track.status is not TrackStatus.READY:
            raise AppError("La canción todavía no está lista.", code="not_ready")
        return track

    def _remove(self, track: Track) -> None:
        self._storage.delete_prefix(track.prefix)
        self._tracks.delete(track.owner_id, track.id)
