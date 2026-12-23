"""Persistencia de canciones. `TrackRepository` es el contrato para Firestore (Fase 5)."""

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

from .models import AudioInfo, Track, TrackStatus


class TrackRepository(Protocol):
    def add(self, track: Track) -> None: ...
    def get(self, owner_id: str, track_id: str) -> Track | None: ...
    def list_ready(self, owner_id: str) -> list[Track]: ...
    def claim_analysis(self, owner_id: str, track_id: str, abandoned_before: datetime) -> bool: ...
    def release_analysis(self, owner_id: str, track_id: str) -> None: ...
    def finish_analysis(self, owner_id: str, track_id: str, audio: AudioInfo) -> bool: ...
    def delete(self, owner_id: str, track_id: str) -> None: ...
    def list_unfinished(self, before: datetime) -> list[Track]: ...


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
    audio TEXT
);
CREATE INDEX IF NOT EXISTS tracks_by_owner ON tracks (owner_id, created_at DESC);
"""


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

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self._path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _track(row: sqlite3.Row) -> Track:
        data = dict(row)
        audio = data.pop("audio")
        return Track(**data, audio=AudioInfo.model_validate_json(audio) if audio else None)

    def add(self, track: Track) -> None:
        with self._connect() as db:
            db.execute(
                "INSERT INTO tracks VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)",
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
        return self._track(row) if row else None

    def list_ready(self, owner_id: str) -> list[Track]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM tracks WHERE owner_id = ? AND status = ? ORDER BY created_at DESC",
                (owner_id, TrackStatus.READY),
            ).fetchall()
        return [self._track(row) for row in rows]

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
