"""Persistencia de canciones. `TrackRepository` es el contrato para Firestore (Fase 5)."""

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

from .models import AudioInfo, HarmonyStatus, Job, JobStatus, Track, TrackStatus


class TrackRepository(Protocol):
    def add(self, track: Track) -> None: ...
    def get(self, owner_id: str, track_id: str) -> Track | None: ...
    def list_ready(self, owner_id: str) -> list[Track]: ...
    def claim_analysis(self, owner_id: str, track_id: str, abandoned_before: datetime) -> bool: ...
    def release_analysis(self, owner_id: str, track_id: str) -> None: ...
    def finish_analysis(self, owner_id: str, track_id: str, audio: AudioInfo) -> bool: ...
    def delete(self, owner_id: str, track_id: str) -> None: ...
    def list_unfinished(self, before: datetime) -> list[Track]: ...
    def set_harmony(self, track: Track, status: HarmonyStatus) -> None: ...
    def next_without_harmony(self) -> Track | None: ...
    def set_instruments(self, track: Track, found: list[str]) -> None: ...
    def set_listening(self, track: Track, progress: float | None) -> None: ...
    def next_without_instruments(self) -> Track | None: ...


class JobQueue(Protocol):
    """Cola de separaciones. Con Cloud Tasks (Fase 5), `claim` lo reemplaza la entrega HTTP."""

    def enqueue(self, owner_id: str, track_id: str, requested: list[str]) -> None: ...
    def claim(self, abandoned_before: datetime, max_attempts: int) -> Job | None: ...
    def report(self, job: Job, progress: float) -> bool: ...
    def succeed(self, job: Job, engine: str, stems: list[str]) -> bool: ...
    def fail(self, job: Job, message: str) -> None: ...


_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    extension TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    audio TEXT,
    harmony TEXT,
    instruments TEXT,
    listening REAL
);
CREATE INDEX IF NOT EXISTS tracks_by_owner ON tracks (owner_id, created_at DESC);
CREATE TABLE IF NOT EXISTS jobs (
    track_id TEXT PRIMARY KEY REFERENCES tracks (id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    status TEXT NOT NULL,
    progress REAL NOT NULL,
    attempts INTEGER NOT NULL,
    engine TEXT,
    stems TEXT NOT NULL,
    requested TEXT NOT NULL DEFAULT '["vocals", "drums", "bass"]',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

_ADD_REQUESTED = (
    "ALTER TABLE jobs ADD COLUMN requested TEXT NOT NULL "
    """DEFAULT '["vocals", "drums", "bass"]'"""
)


def _stamp(moment: datetime) -> str:
    # Ancho fijo y UTC: el orden alfabético coincide con el cronológico.
    return moment.astimezone(UTC).isoformat(timespec="microseconds")


def _now() -> str:
    return _stamp(datetime.now(UTC))


class SqliteTrackRepository:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        with self._connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(_SCHEMA)
            # Bases creadas antes de poder elegir pistas.
            columns = {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}
            if "requested" not in columns:
                db.execute(_ADD_REQUESTED)
            # Y las anteriores a los análisis de acordes y de instrumentos.
            columns = {row["name"] for row in db.execute("PRAGMA table_info(tracks)")}
            for name, kind in (("harmony", "TEXT"), ("instruments", "TEXT"), ("listening", "REAL")):
                if name not in columns:
                    db.execute(f"ALTER TABLE tracks ADD COLUMN {name} {kind}")

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self._path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _track(row: sqlite3.Row) -> Track:
        data = dict(row)
        audio = data.pop("audio")
        instruments = data.pop("instruments")
        return Track(
            **data,
            audio=AudioInfo.model_validate_json(audio) if audio else None,
            instruments=json.loads(instruments) if instruments else None,
        )

    @staticmethod
    def _job(row: sqlite3.Row) -> Job:
        data = dict(row)
        return Job(
            **{
                **data,
                "stems": json.loads(data["stems"]),
                "requested": json.loads(data["requested"]),
            }
        )

    def _with_jobs(self, db: sqlite3.Connection, owner_id: str, tracks: list[Track]) -> list[Track]:
        rows = db.execute("SELECT * FROM jobs WHERE owner_id = ?", (owner_id,)).fetchall()
        jobs = {row["track_id"]: self._job(row) for row in rows}
        return [track.model_copy(update={"separation": jobs.get(track.id)}) for track in tracks]

    def add(self, track: Track) -> None:
        with self._connect() as db:
            db.execute(
                """INSERT INTO tracks (id, owner_id, title, extension, size_bytes, status,
                                       created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    track.id,
                    track.owner_id,
                    track.title,
                    track.extension,
                    track.size_bytes,
                    track.status,
                    _stamp(track.created_at),
                    _stamp(track.updated_at),
                ),
            )

    def get(self, owner_id: str, track_id: str) -> Track | None:
        with self._connect() as db:
            row = db.execute(
                "SELECT * FROM tracks WHERE id = ? AND owner_id = ?", (track_id, owner_id)
            ).fetchone()
            return self._with_jobs(db, owner_id, [self._track(row)])[0] if row else None

    def list_ready(self, owner_id: str) -> list[Track]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM tracks WHERE owner_id = ? AND status = ? ORDER BY created_at DESC",
                (owner_id, TrackStatus.READY),
            ).fetchall()
            return self._with_jobs(db, owner_id, [self._track(row) for row in rows])

    def claim_analysis(self, owner_id: str, track_id: str, abandoned_before: datetime) -> bool:
        """Reserva el análisis. Solo una petición gana; recupera los que un proceso caído dejó."""
        with self._connect() as db:
            cursor = db.execute(
                """UPDATE tracks SET status = ?, updated_at = ?
                   WHERE id = ? AND owner_id = ?
                     AND (status = ? OR (status = ? AND updated_at < ?))""",
                (
                    TrackStatus.ANALYZING,
                    _now(),
                    track_id,
                    owner_id,
                    TrackStatus.UPLOADING,
                    TrackStatus.ANALYZING,
                    _stamp(abandoned_before),
                ),
            )
            return cursor.rowcount == 1

    def release_analysis(self, owner_id: str, track_id: str) -> None:
        with self._connect() as db:
            db.execute(
                """UPDATE tracks SET status = ?, updated_at = ?
                   WHERE id = ? AND owner_id = ? AND status = ?""",
                (TrackStatus.UPLOADING, _now(), track_id, owner_id, TrackStatus.ANALYZING),
            )

    def finish_analysis(self, owner_id: str, track_id: str, audio: AudioInfo) -> bool:
        with self._connect() as db:
            cursor = db.execute(
                """UPDATE tracks SET status = ?, audio = ?, updated_at = ?
                   WHERE id = ? AND owner_id = ? AND status = ?""",
                (
                    TrackStatus.READY,
                    audio.model_dump_json(),
                    _now(),
                    track_id,
                    owner_id,
                    TrackStatus.ANALYZING,
                ),
            )
            return cursor.rowcount == 1

    def delete(self, owner_id: str, track_id: str) -> None:
        with self._connect() as db:
            db.execute("DELETE FROM tracks WHERE id = ? AND owner_id = ?", (track_id, owner_id))

    def list_unfinished(self, before: datetime) -> list[Track]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM tracks WHERE status != ? AND updated_at < ?",
                (TrackStatus.READY, _stamp(before)),
            ).fetchall()
        return [self._track(row) for row in rows]

    def set_harmony(self, track: Track, status: HarmonyStatus) -> None:
        with self._connect() as db:
            db.execute("UPDATE tracks SET harmony = ? WHERE id = ?", (status, track.id))

    def next_without_harmony(self) -> Track | None:
        """Canción ya separada que falta por analizar: las de antes de existir el análisis."""
        with self._connect() as db:
            row = db.execute(
                """SELECT tracks.* FROM tracks JOIN jobs ON jobs.track_id = tracks.id
                   WHERE jobs.status = ? AND tracks.harmony IS NULL
                   ORDER BY tracks.created_at DESC LIMIT 1""",
                (JobStatus.SUCCEEDED,),
            ).fetchone()
            return self._with_jobs(db, row["owner_id"], [self._track(row)])[0] if row else None

    def set_instruments(self, track: Track, found: list[str]) -> None:
        with self._connect() as db:
            db.execute(
                "UPDATE tracks SET instruments = ?, listening = NULL WHERE id = ?",
                (json.dumps(found), track.id),
            )

    def set_listening(self, track: Track, progress: float | None) -> None:
        with self._connect() as db:
            db.execute("UPDATE tracks SET listening = ? WHERE id = ?", (progress, track.id))

    def next_without_instruments(self) -> Track | None:
        with self._connect() as db:
            row = db.execute(
                """SELECT * FROM tracks WHERE status = ? AND instruments IS NULL
                   ORDER BY created_at DESC LIMIT 1""",
                (TrackStatus.READY,),
            ).fetchone()
            return self._track(row) if row else None

    # --- Cola de separaciones ---

    def has_queued(self) -> bool:
        with self._connect() as db:
            query = "SELECT 1 FROM jobs WHERE status = ? LIMIT 1"
            return db.execute(query, (JobStatus.QUEUED,)).fetchone() is not None

    def enqueue(self, owner_id: str, track_id: str, requested: list[str]) -> None:
        """Crea el trabajo, o lo reinicia si falló o si terminó con otras pistas.

        Si está en curso, o ya terminado con las mismas, no lo toca.
        """
        now = _now()
        with self._connect() as db:
            db.execute(
                """INSERT INTO jobs (track_id, owner_id, status, progress, attempts, stems,
                                     requested, created_at, updated_at)
                   VALUES (?, ?, ?, 0, 0, '[]', ?, ?, ?)
                   ON CONFLICT (track_id) DO UPDATE SET
                     status = excluded.status, progress = 0, attempts = 0, error = NULL,
                     requested = excluded.requested,
                     created_at = excluded.created_at, updated_at = excluded.updated_at
                   WHERE jobs.status = ?
                      OR (jobs.status = ? AND jobs.requested != excluded.requested)""",
                (
                    track_id,
                    owner_id,
                    JobStatus.QUEUED,
                    json.dumps(requested),
                    now,
                    now,
                    JobStatus.FAILED,
                    JobStatus.SUCCEEDED,
                ),
            )

    def claim(self, abandoned_before: datetime, max_attempts: int) -> Job | None:
        """Toma el trabajo más antiguo, o uno cuyo worker dejó de dar señales."""
        stale = (JobStatus.PROCESSING, _stamp(abandoned_before))
        with self._connect() as db:
            db.execute(
                """UPDATE jobs SET status = ?, error = ?, updated_at = ?
                   WHERE status = ? AND updated_at < ? AND attempts >= ?""",
                (
                    JobStatus.FAILED,
                    "La separación se interrumpió varias veces. Inténtalo de nuevo.",
                    _now(),
                    *stale,
                    max_attempts,
                ),
            )
            row = db.execute(
                """UPDATE jobs SET status = ?, progress = 0, attempts = attempts + 1, updated_at = ?
                   WHERE track_id = (
                     SELECT track_id FROM jobs
                     WHERE status = ? OR (status = ? AND updated_at < ?)
                     ORDER BY created_at LIMIT 1)
                   RETURNING *""",
                (JobStatus.PROCESSING, _now(), JobStatus.QUEUED, *stale),
            ).fetchone()
        return self._job(row) if row else None

    def requeue_interrupted(self) -> int:
        """Devuelve a la cola lo que quedó a medias. Solo es válido con un único worker."""
        with self._connect() as db:
            db.execute("UPDATE tracks SET listening = NULL WHERE listening IS NOT NULL")
            return db.execute(
                "UPDATE jobs SET status = ?, progress = 0, updated_at = ? WHERE status = ?",
                (JobStatus.QUEUED, _now(), JobStatus.PROCESSING),
            ).rowcount

    def _update_claimed(self, job: Job, changes: str, values: tuple) -> bool:
        # `attempts` identifica la reserva: un worker dado por muerto que revive no
        # puede pisar el trabajo de quien lo sustituyó.
        with self._connect() as db:
            cursor = db.execute(
                f"UPDATE jobs SET {changes}, updated_at = ? "  # noqa: S608 (texto constante)
                "WHERE track_id = ? AND status = ? AND attempts = ?",
                (*values, _now(), job.track_id, JobStatus.PROCESSING, job.attempts),
            )
            return cursor.rowcount == 1

    def report(self, job: Job, progress: float) -> bool:
        """Guarda el progreso. Falso si el trabajo ya no es de este worker (o se eliminó)."""
        return self._update_claimed(job, "progress = ?", (progress,))

    def succeed(self, job: Job, engine: str, stems: list[str]) -> bool:
        return self._update_claimed(
            job,
            "status = ?, progress = 1, engine = ?, stems = ?",
            (JobStatus.SUCCEEDED, engine, json.dumps(stems)),
        )

    def fail(self, job: Job, message: str) -> None:
        self._update_claimed(job, "status = ?, error = ?", (JobStatus.FAILED, message))
