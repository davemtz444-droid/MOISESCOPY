"""Descarga y verificación de los pesos de los modelos."""

import hashlib
import logging
import os
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Weights:
    name: str
    url: str
    file: str
    sha256: str


def ensure_weights(weights: Weights, models_dir: Path) -> Path:
    """Descarga los pesos la primera vez. Algunos formatos ejecutan código al cargarse: se
    verifica siempre el checksum completo antes de usarlos."""
    path = models_dir / weights.file
    if not path.exists():
        logger.info("descargando el modelo %s", weights.name)
        models_dir.mkdir(parents=True, exist_ok=True)
        partial = path.with_name(f"{path.name}.{uuid4().hex}.part")
        try:
            urllib.request.urlretrieve(weights.url, partial)  # noqa: S310
            os.replace(partial, path)
        finally:
            partial.unlink(missing_ok=True)
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != weights.sha256:
            raise RuntimeError(f"El checksum de {path} no coincide. Bórralo y vuelve a empezar.")
    return path
