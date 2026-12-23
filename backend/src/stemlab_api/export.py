"""Exportación de la mezcla y de las pistas, por bloques: la memoria no depende de la duración."""

import io
import math
import re
import struct
import zipfile
from collections.abc import Iterator
from datetime import datetime

import numpy as np

from .audio import from_pcm24, to_pcm24
from .models import MixRequest
from .storage import Storage

HEADER_BYTES = 44
_FRAME_BYTES = 6
_BLOCK_FRAMES = 1 << 17
_COPY_BYTES = 1 << 20
# Margen al atenuar, para que el redondeo no roce el máximo.
_CEILING = 10 ** (-0.1 / 20)

STEM_LABELS = {
    "vocals": "Voz",
    "drums": "Batería",
    "bass": "Bajo",
    "guitar": "Guitarra",
    "piano": "Teclado",
    "other": "Resto",
}


def file_name(title: str, suffix: str) -> str:
    """Nombre válido también en Windows."""
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", title)
    return f"{safe} - {suffix}"


def stem_file_name(title: str, stem: str) -> str:
    return file_name(title, f"{STEM_LABELS.get(stem, stem)}.wav")


def _pan_matrix(pan: float) -> np.ndarray:
    """La misma ley que StereoPannerNode, para que el archivo suene igual que la consola."""
    angle = (pan + 1 if pan <= 0 else pan) * math.pi / 2
    left, right = math.cos(angle), math.sin(angle)
    if pan <= 0:
        return np.array([[1, left], [0, right]], np.float32)
    return np.array([[left, 0], [right, 1]], np.float32)


def _mix_blocks(storage: Storage, keys: dict[str, str], mix: MixRequest) -> Iterator[np.ndarray]:
    """Bloques (muestras, 2) de la mezcla, sin limitar."""
    # El orden de los canales no importa: la suma es la misma.
    matrices = [
        _pan_matrix(channel.pan) * channel.gain * mix.master for channel in mix.channels.values()
    ]
    files = []
    try:
        for name in mix.channels:
            files.append(storage.open(keys[name]))
            files[-1].seek(HEADER_BYTES)
        while True:
            parts = [from_pcm24(file.read(_BLOCK_FRAMES * _FRAME_BYTES), 2) for file in files]
            if not len(parts[0]):
                return
            yield sum(part @ matrix.T for part, matrix in zip(parts, matrices, strict=True))
    finally:
        for file in files:
            file.close()


def mix_peak(storage: Storage, keys: dict[str, str], mix: MixRequest) -> float:
    return max((float(np.abs(b).max()) for b in _mix_blocks(storage, keys, mix)), default=0.0)


def safe_scale(peak: float) -> float:
    return _CEILING / peak if peak > 1 else 1.0


def mix_wav(storage: Storage, keys: dict[str, str], mix: MixRequest) -> tuple[bytes, Iterator]:
    """Cabecera y bloques del WAV. Todos los stems de una canción miden lo mismo."""
    with storage.open(keys[next(iter(mix.channels))]) as file:
        header = file.read(HEADER_BYTES)
    return header, (to_pcm24(block) for block in _mix_blocks(storage, keys, mix))


def wav_size(header: bytes) -> int:
    return HEADER_BYTES + struct.unpack("<I", header[40:44])[0]


class _Outbox(io.RawIOBase):
    """Destino sin retroceso: `zipfile` escribe aquí y se vacía tras cada bloque."""

    def __init__(self):
        self._data = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        self._data += data
        return len(data)

    def take(self) -> bytes:
        data = bytes(self._data)
        self._data.clear()
        return data


def zip_stream(storage: Storage, files: dict[str, str], created: datetime) -> Iterator[bytes]:
    """ZIP sin comprimir (el PCM apenas se reduce). `files` es nombre -> clave."""
    outbox = _Outbox()
    with zipfile.ZipFile(outbox, "w", zipfile.ZIP_STORED) as archive:
        for name, key in files.items():
            info = zipfile.ZipInfo(name, created.timetuple()[:6])
            info.external_attr = 0o644 << 16
            with storage.open(key) as source, archive.open(info, "w") as target:
                while data := source.read(_COPY_BYTES):
                    target.write(data)
                    yield outbox.take()
    yield outbox.take()
