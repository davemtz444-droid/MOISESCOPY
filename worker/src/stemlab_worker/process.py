"""Procesa un trabajo: descarga el original, separa y guarda los stems."""

import logging
import subprocess
import tempfile
import wave
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np
from stemlab_api import audio
from stemlab_api.models import REST_STEM, HarmonyStatus, Job, Track
from stemlab_api.repository import JobQueue, TrackRepository
from stemlab_api.storage import Storage

from . import harmony
from .engine import Engine
from .instruments import InstrumentDetector

logger = logging.getLogger(__name__)

ChooseEngine = Callable[[Sequence[str]], Engine]

_DECODE_TIMEOUT = 300
# El modelo ocupa casi todo el tiempo; el resto es escribir los stems.
_SEPARATION_SHARE = 0.95


class Cancelled(Exception):
    """La canción se eliminó o el trabajo pasó a otro worker."""


def process(
    job: Job,
    choose: ChooseEngine,
    storage: Storage,
    tracks: TrackRepository,
    jobs: JobQueue,
    detector: InstrumentDetector | None = None,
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
    engine = choose(job.requested)
    with storage.local_copy(track.source_key) as source:
        mix = _decode(source, track, engine.sample_rate)
    logger.info("audio leído track=%s, empieza el modelo", job.track_id)
    report(0)
    output = engine.separate(mix, lambda p: report(p * _SEPARATION_SHARE))
    logger.info("analizando acordes track=%s", job.track_id)
    # Aquí están todas las pistas del modelo, no solo las pedidas.
    separated = dict(zip(engine.stems, output, strict=True))
    _analyze(track, mix, separated, engine.sample_rate, storage, tracks)
    if detector:
        # Con la canción entera separada se afina lo que se vio en los fragmentos.
        _find_instruments(track, tracks, lambda: detector.find([separated], engine.sample_rate))
    separated.clear()
    names = [*job.requested, REST_STEM]
    stems = _select(mix, engine, output, job.requested)
    del output
    try:
        # Las pistas de una separación anterior pueden ser otras.
        storage.delete_prefix(track.stems_prefix)
        _save(track, names, stems, engine.sample_rate, storage, report)
        if not jobs.succeed(job, engine.name, names):
            raise Cancelled
    except Cancelled:
        # Si se eliminó a mitad de la escritura, no dejar archivos huérfanos.
        if tracks.get(job.owner_id, job.track_id) is None:
            storage.delete_prefix(track.prefix)
        raise


def analyze_saved(track: Track, storage: Storage, tracks: TrackRepository) -> None:
    """Analiza una canción separada antes de que existiera el análisis, con sus pistas."""
    stems = {}
    for name in track.separation.stems:
        with storage.open(track.stem_key(name)) as file, wave.open(file) as reader:
            sample_rate = reader.getframerate()
            data = reader.readframes(reader.getnframes())
        stems[name] = audio.from_pcm24(data, 2).T.astype(np.float32)
    _analyze(track, sum(stems.values()), stems, sample_rate, storage, tracks)


def preview_instruments(
    track: Track,
    engine: Engine,
    detector: InstrumentDetector,
    storage: Storage,
    tracks: TrackRepository,
    interrupted: Callable[[], bool],
) -> None:
    """Reconoce los instrumentos de una canción recién subida, antes de separarla."""

    def find() -> list[str] | None:
        tracks.set_listening(track, 0)
        with storage.local_copy(track.source_key) as source:
            mix = _decode(source, track, engine.sample_rate)
        found = detector.preview(
            mix, engine, interrupted, lambda done: tracks.set_listening(track, done)
        )
        if found is None:
            tracks.set_listening(track, None)  # Vuelve a esperar su turno.
        return found

    _find_instruments(track, tracks, find)


def _find_instruments(
    track: Track, tracks: TrackRepository, find: Callable[[], list[str] | None]
) -> None:
    """También es un extra. Si falla se guarda una lista vacía, para no repetirlo sin fin."""
    try:
        found = find()
    except Exception:
        logger.exception("no se pudieron reconocer los instrumentos track=%s", track.id)
        found = []
    if found is not None:
        logger.info("instrumentos track=%s %s", track.id, ", ".join(found) or "ninguno claro")
        tracks.set_instruments(track, found)


def _analyze(
    track: Track,
    mix: np.ndarray,
    stems: dict[str, np.ndarray],
    sample_rate: int,
    storage: Storage,
    tracks: TrackRepository,
) -> None:
    """Los acordes son un extra: si fallan, la separación sigue adelante."""
    status = HarmonyStatus.FAILED
    try:
        harmonic = mix.copy()
        for name in ("drums", "vocals"):
            if name in stems:
                harmonic -= stems[name]
        result = harmony.analyze(harmonic, stems.get("drums", mix), stems.get("bass"), sample_rate)
        if result:
            storage.write(track.harmony_key, result.model_dump_json().encode())
            status = HarmonyStatus.READY
    except Exception:
        logger.exception("no se pudieron analizar los acordes track=%s", track.id)
    tracks.set_harmony(track, status)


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


def _select(
    mix: np.ndarray, engine: Engine, output: np.ndarray, requested: list[str]
) -> np.ndarray:
    """Las pistas pedidas y, al final, el resto.

    El resto es la mezcla menos lo pedido, no la suma de lo que da el modelo: así todas las
    pistas juntas reproducen la canción original.
    """
    chosen = output[[engine.stems.index(name) for name in requested]]
    return np.concatenate([chosen, (mix - chosen.sum(axis=0))[None]])


def _save(
    track: Track,
    names: list[str],
    stems: np.ndarray,
    sample_rate: int,
    storage: Storage,
    report: Callable[[float], None],
) -> None:
    # Un stem puede superar el máximo aunque la mezcla no lo haga. Se atenúan todos por
    # igual para no recortar y conservar el equilibrio entre ellos.
    peak = float(np.abs(stems).max())
    if peak > 1:
        stems = stems / peak
    with tempfile.TemporaryDirectory() as folder:
        for index, (name, samples) in enumerate(zip(names, stems, strict=True)):
            path = Path(folder) / f"{name}.wav"
            write_wav(path, samples, sample_rate)
            storage.write_file(track.stem_key(name), path)
            path.unlink()
            storage.write(
                track.stem_waveform_key(name),
                audio.waveform_of(samples).model_dump_json().encode(),
            )
            share = (index + 1) / len(names)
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
