"""Inspección de audio con FFmpeg.

Los archivos vienen de usuarios, así que FFmpeg se limita a los demuxers admitidos y al
protocolo de archivo: sin esto, una playlist renombrada a .mp3 podría leer otras rutas.
"""

import json
import subprocess
import tempfile
import threading
from pathlib import Path

import numpy as np

from .errors import InvalidAudio
from .models import AudioInfo, Waveform

# extensión -> (demuxer de FFmpeg, prefijo de códec admitido)
FORMATS = {
    ".wav": ("wav", "pcm_"),
    ".mp3": ("mp3", "mp3"),
    ".flac": ("flac", "flac"),
}

WAVEFORM_BINS = 1600
_BLOCK_FRAMES = 256
_READ_BLOCKS = 1024
_PROBE_TIMEOUT = 30
_DECODE_TIMEOUT = 180


def _input_args(path: Path, demuxer: str) -> list[str]:
    return ["-protocol_whitelist", "file", "-f", demuxer, "-i", f"file:{path}"]


def analyze(
    path: Path, extension: str, *, min_seconds: float, max_seconds: float
) -> tuple[AudioInfo, Waveform]:
    """Valida el archivo decodificándolo entero y calcula su forma de onda."""
    demuxer, codec_prefix = FORMATS[extension]
    label = extension[1:].upper()
    _check_signature(path, extension, label)
    stream, declared_seconds = _probe(path, demuxer, label)

    codec = stream.get("codec_name", "")
    channels = int(stream.get("channels", 0))
    sample_rate = int(stream.get("sample_rate", 0))
    if not codec.startswith(codec_prefix):
        raise InvalidAudio(f"El contenido del archivo no es {label} válido.")
    if channels not in (1, 2):
        raise InvalidAudio(f"Solo se admite audio mono o estéreo; este tiene {channels} canales.")
    if not 8_000 <= sample_rate <= 192_000:
        raise InvalidAudio(f"La frecuencia de muestreo de {sample_rate} Hz no está admitida.")

    frames, waveform = _decode(path, demuxer, channels, sample_rate, max_seconds)
    duration = frames / sample_rate
    if duration > max_seconds:
        raise InvalidAudio(
            f"La canción supera el máximo de {max_seconds / 60:g} minutos.", code="audio_too_long"
        )
    if duration < min_seconds:
        raise InvalidAudio(
            f"El audio dura menos de {min_seconds:g} segundos.", code="audio_too_short"
        )
    # Solo FLAC declara una duración fiable: en MP3 puede ser una estimación y en WAV
    # grabado en streaming la cabecera no conoce el tamaño final.
    if extension == ".flac" and duration < declared_seconds * 0.98:
        raise InvalidAudio("El archivo está incompleto o dañado. Expórtalo de nuevo y súbelo.")

    info = AudioInfo(
        format=label,
        codec=codec,
        duration_seconds=round(duration, 3),
        sample_rate=sample_rate,
        channels=channels,
    )
    return info, waveform


def decode_command(path: Path, extension: str, sample_rate: int, channels: int) -> list[str]:
    """Orden que escribe el audio en stdout: float32 intercalado, a la frecuencia pedida."""
    return [
        "ffmpeg", "-v", "error", "-nostdin", *_input_args(path, FORMATS[extension][0]),
        "-map", "0:a:0", "-ac", str(channels), "-ar", str(sample_rate), "-f", "f32le", "pipe:1",
    ]  # fmt: skip


def to_pcm24(samples: np.ndarray) -> bytes:
    """PCM de 24 bits intercalado desde un array (muestras, canales)."""
    values = np.round(np.clip(samples, -1, 1) * 8_388_607).astype("<i4")
    return values.reshape(-1, 1).view("u1")[:, :3].tobytes()


def from_pcm24(data: bytes, channels: int) -> np.ndarray:
    """Inversa de `to_pcm24`, en float32."""
    raw = np.frombuffer(data, "u1").reshape(-1, 3)
    wide = np.zeros((len(raw), 4), "u1")
    wide[:, 1:] = raw
    return (wide.view("<i4").reshape(-1, channels) / 2**31).astype(np.float32)


def waveform_of(samples: np.ndarray) -> Waveform:
    """Forma de onda de un array (canales, muestras)."""
    padding = -samples.shape[1] % _BLOCK_FRAMES
    blocks = np.pad(samples, ((0, 0), (0, padding))).reshape(samples.shape[0], -1, _BLOCK_FRAMES)
    return _to_waveform(np.abs(blocks).max(axis=(0, 2)), np.square(blocks).mean(axis=(0, 2)))


def _check_signature(path: Path, extension: str, label: str) -> None:
    with path.open("rb") as file:
        head = file.read(12)
    valid = {
        ".wav": head[:4] in (b"RIFF", b"RF64") and head[8:12] == b"WAVE",
        ".flac": head[:4] == b"fLaC" or head[:3] == b"ID3",
        ".mp3": head[:3] == b"ID3" or (len(head) > 1 and head[0] == 0xFF and head[1] >= 0xE0),
    }[extension]
    if not valid:
        raise InvalidAudio(f"El contenido del archivo no es {label} válido.")


def _probe(path: Path, demuxer: str, label: str) -> tuple[dict, float]:
    result = _run_probe(path, demuxer)
    if result is None:
        raise InvalidAudio(f"No se pudo leer el archivo como {label}.")
    streams = result.get("streams") or []
    if not streams:
        raise InvalidAudio("El archivo no contiene ninguna pista de audio.")
    return streams[0], float(result.get("format", {}).get("duration", 0) or 0)


def _run_probe(path: Path, demuxer: str) -> dict | None:
    command = [
        "ffprobe", "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=codec_name,sample_rate,channels:format=duration",
        "-of", "json", *_input_args(path, demuxer),
    ]  # fmt: skip
    try:
        done = subprocess.run(command, capture_output=True, timeout=_PROBE_TIMEOUT)  # noqa: S603
    except subprocess.TimeoutExpired:
        return None
    return json.loads(done.stdout) if done.returncode == 0 else None


def _decode(
    path: Path, demuxer: str, channels: int, sample_rate: int, max_seconds: float
) -> tuple[int, Waveform]:
    """Decodifica en streaming: la memoria no crece con la duración de la canción."""
    command = [
        "ffmpeg", "-v", "error", "-nostdin", *_input_args(path, demuxer),
        "-map", "0:a:0", "-t", str(max_seconds + 1), "-ac", str(channels),
        "-ar", str(sample_rate), "-f", "f32le", "pipe:1",
    ]  # fmt: skip
    block_values = _BLOCK_FRAMES * channels
    peaks: list[np.ndarray] = []
    powers: list[np.ndarray] = []
    values = 0

    with tempfile.TemporaryFile() as stderr:
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=stderr)  # noqa: S603
        watchdog = threading.Timer(_DECODE_TIMEOUT, process.kill)
        watchdog.start()
        try:
            while chunk := process.stdout.read(block_values * _READ_BLOCKS * 4):
                samples = np.frombuffer(chunk[: len(chunk) // 4 * 4], dtype="<f4")
                values += samples.size
                # NaN o infinitos posibles en WAV de coma flotante.
                samples = np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0)
                padding = -samples.size % block_values
                blocks = np.pad(samples, (0, padding)).reshape(-1, block_values)
                peaks.append(np.abs(blocks).max(axis=1))
                powers.append(np.square(blocks, dtype=np.float64).mean(axis=1))
        finally:
            watchdog.cancel()
            process.kill()
            process.stdout.close()
            returncode = process.wait()

    if returncode != 0 or values == 0:
        raise InvalidAudio("El archivo está dañado y no se puede decodificar.")
    return values // channels, _to_waveform(np.concatenate(peaks), np.concatenate(powers))


def _to_waveform(peaks: np.ndarray, powers: np.ndarray) -> Waveform:
    bins = min(WAVEFORM_BINS, peaks.size)
    starts = np.arange(bins) * peaks.size // bins
    counts = np.diff(np.append(starts, peaks.size))
    peak = np.maximum.reduceat(peaks, starts)
    rms = np.sqrt(np.add.reduceat(powers, starts) / counts)
    return Waveform(
        peak=np.clip(peak, 0, 1).round(3).tolist(),
        rms=np.clip(rms, 0, 1).round(3).tolist(),
    )
