"""Contrato de los motores de separación.

Añadir un modelo es implementar `Engine` y añadirlo al catálogo de `EnginePool`.
"""

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Protocol

import numpy as np

Progress = Callable[[float], None]


class Engine(Protocol):
    name: str
    stems: tuple[str, ...]
    sample_rate: int

    def separate(self, mix: np.ndarray, on_progress: Progress) -> np.ndarray:
        """Recibe (2, muestras) float32 y devuelve (stems, 2, muestras).

        `on_progress` recibe valores de 0 a 1 y puede lanzar una excepción para cancelar.
        """
        ...


class EnginePool:
    """Elige el modelo según las pistas pedidas y lo carga la primera vez que hace falta."""

    def __init__(self, models_dir: Path):
        from .htdemucs import FOUR_STEMS, SIX_STEMS

        self._models_dir = models_dir
        # Por orden de preferencia: el de cuatro separa mejor voz, batería y bajo.
        self._catalog = (FOUR_STEMS, SIX_STEMS)
        self._loaded: dict[str, Engine] = {}

    def __call__(self, requested: Sequence[str]) -> Engine:
        from .htdemucs import HTDemucsEngine

        for model in self._catalog:
            if set(requested) <= set(model.stems):
                name = model.weights.name
                if name not in self._loaded:
                    self._loaded[name] = HTDemucsEngine(model, self._models_dir)
                return self._loaded[name]
        raise ValueError(f"Ningún modelo separa {', '.join(requested)}")
