"""Procesa un trabajo: descarga el original, separa y guarda los stems."""

import logging
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
from stemlab_api import audio
from stemlab_api.models import Job, Track
from stemlab_api.repository import JobQueue, TrackRepository
from stemlab_api.storage import Storage

from .engine import Engine

logger = logging.getLogger(__name__)

_DECODE_TIMEOUT = 300
# El modelo ocupa casi todo el tiempo; el resto es escribir los stems.
_SEPARATION_SHARE = 0.95


class Cancelled(Exception):
    """La canción se eliminó o el trabajo pasó a otro worker."""


def process(
    job: Job, engine: Engine, storage: Storage, tracks: TrackRepository, jobs: JobQueue
) -> None:
    logged = -1

    def report(progress: float) -> None:
        nonlocal logged
        if (tenth := int(progress * 10)) > logged:
            logged = tenth
            logger.info("progreso track=%s %d %%", job.track_id, round(progress * 100))
        if not jobs.report(job, round(progress, 3)):
            raise Cancelled

    track = tracks.get(job.owner_id, job.track_id)
    if track is None:
        raise Cancelled
    with storage.local_copy(track.source_key) as source:
        mix = _decode(source, track, engine.sample_rate)
    logger.info("audio leído track=%s, empieza el modelo", job.track_id)
    report(0)
    stems = engine.separate(mix, lambda p: report(p * _SEPARATION_SHARE))
    try:
        _save(track, engine, stems, storage, report)
        if not jobs.succeed(job, engine.name, list(engine.stems)):
            raise Cancelled
    except Cancelled:
        # Si se eliminó a mitad de la escritura, no dejar archivos huérfanos.
        if tracks.get(job.owner_id, job.track_id) is None:
            storage.delete_prefix(track.prefix)
        raise


def _decode(path: Path, track: Track, sample_rate: int) -> np.ndarray:
    channels = track.audio.channels
    done = subprocess.run(  # noqa: S603
        audio.decode_command(path, track.extension, sample_rate, channels),
        capture_output=True,
        timeout=_DECODE_TIMEOUT,
    )
    if done.returncode != 0 or not done.stdout:
        raise RuntimeError(f"FFmpeg no pudo decodificar: {done.stderr[-500:]!r}")
    samples = np.frombuffer(done.stdout, dtype="<f4").reshape(-1, channels).T
    if channels == 1:
        # Aquí y no en FFmpeg, que al pasar de mono a estéreo atenúa 3 dB.
        samples = np.repeat(samples, 2, axis=0)
    return np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0).astype(np.float32)


def _save(track: Track, engine: Engine, stems: np.ndarray, storage: Storage, report) -> None:
    # Un stem puede superar el máximo aunque la mezcla no lo haga. Se atenúan todos por
    # igual para no recortar y conservar el equilibrio entre ellos.
    peak = float(np.abs(stems).max())
    if peak > 1:
        stems = stems / peak
    with tempfile.TemporaryDirectory() as folder:
        for index, (name, samples) in enumerate(zip(engine.stems, stems, strict=True)):
            path = Path(folder) / f"{name}.wav"
            write_wav(path, samples, engine.sample_rate)
            storage.write_file(track.stem_key(name), path)
            path.unlink()
            storage.write(
                track.stem_waveform_key(name),
                audio.waveform_of(samples).model_dump_json().encode(),
            )
            share = (index + 1) / len(engine.stems)
            report(_SEPARATION_SHARE + (1 - _SEPARATION_SHARE) * share)


def write_wav(path: Path, samples: np.ndarray, sample_rate: int) -> None:
    """WAV PCM de 24 bits con cabecera de 44 bytes: el reproductor lee tramos por posición."""
    with wave.open(str(path), "wb") as file:
        file.setnchannels(samples.shape[0])
        file.setsampwidth(3)
        file.setframerate(sample_rate)
        step = sample_rate * 30
        for start in range(0, samples.shape[1], step):
            file.writeframesraw(audio.to_pcm24(samples[:, start : start + step].T))
