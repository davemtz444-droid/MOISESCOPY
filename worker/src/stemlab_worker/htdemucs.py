"""Motores HTDemucs de 4 y 6 stems.

Aviso: los pesos no tienen licencia comercial clara. Ver docs/MODELOS-Y-LICENCIAS.md.
"""

import hashlib
import logging
import os
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

from .engine import Progress

logger = logging.getLogger(__name__)

_BASE_URL = "https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/"
_OVERLAP = 0.25


@dataclass(frozen=True)
class Weights:
    name: str
    signature: str
    sha256: str
    stems: tuple[str, ...]

    @property
    def file(self) -> str:
        return f"{self.signature}-{self.sha256[:8]}.th"


FOUR_STEMS = Weights(
    name="htdemucs",
    signature="955717e8",
    sha256="8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4",
    stems=("drums", "bass", "other", "vocals"),
)
# Experimental: según sus autores, la guitarra es aceptable y el piano flojo.
SIX_STEMS = Weights(
    name="htdemucs_6s",
    signature="5c90dfd2",
    sha256="34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd",
    stems=("drums", "bass", "other", "vocals", "guitar", "piano"),
)


def ensure_weights(weights: Weights, models_dir: Path) -> None:
    """Descarga los pesos la primera vez. Los .th ejecutan código al cargarse: se verifica
    siempre el checksum completo antes de usarlos."""
    path = models_dir / weights.file
    if not path.exists():
        logger.info("descargando el modelo %s", weights.name)
        models_dir.mkdir(parents=True, exist_ok=True)
        partial = path.with_name(f"{path.name}.{uuid4().hex}.part")
        try:
            urllib.request.urlretrieve(_BASE_URL + weights.file, partial)  # noqa: S310
            os.replace(partial, path)
        finally:
            partial.unlink(missing_ok=True)
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != weights.sha256:
            raise RuntimeError(f"El checksum de {path} no coincide. Bórralo y vuelve a empezar.")


class HTDemucsEngine:
    def __init__(self, weights: Weights, models_dir: Path):
        ensure_weights(weights, models_dir)
        self.name = weights.name
        self._device = "cuda" if torch.cuda.is_available() else "cpu"
        self._model = get_model(weights.signature, repo=models_dir).to(self._device)
        self.stems = tuple(self._model.sources)
        self.sample_rate = int(self._model.samplerate)
        logger.info(
            "motor %s listo en %s (%d hilos)", self.name, self._device, torch.get_num_threads()
        )

    def separate(self, mix: np.ndarray, on_progress: Progress) -> np.ndarray:
        audio = torch.from_numpy(mix)
        reference = audio.mean(0)
        mean, scale = reference.mean(), reference.std() + 1e-8

        segment = int(float(self._model.segment) * self.sample_rate)
        stride = int((1 - _OVERLAP) * segment)
        # Demucs desplaza el audio hasta medio segundo; de ahí el margen.
        total = -(-(mix.shape[1] + self.sample_rate // 2) // stride)
        done = 0

        def callback(event: dict) -> None:
            nonlocal done
            if event["state"] == "end":
                done += 1
                on_progress(min(1.0, done / total))

        # La canción entera queda en RAM; en la GPU solo entra un segmento cada vez.
        output = apply_model(
            self._model,
            ((audio - mean) / scale)[None],
            shifts=1,
            overlap=_OVERLAP,
            device=self._device,
            callback=callback,
        )[0]
        return output.mul_(scale).add_(mean).cpu().numpy()
