"""Contrato de los motores de separación.

Añadir un modelo es implementar `Engine` y registrarlo en `ENGINES`. La cola, el
almacenamiento, la API y la interfaz leen de aquí los nombres de los stems.
"""

from collections.abc import Callable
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


def _htdemucs(models_dir: Path) -> Engine:
    from .htdemucs import HTDemucsEngine

    return HTDemucsEngine(models_dir)


ENGINES: dict[str, Callable[[Path], Engine]] = {"htdemucs": _htdemucs}
