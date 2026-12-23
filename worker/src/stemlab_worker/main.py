"""Bucle del worker: toma trabajos de la cola y los procesa de uno en uno.

El modelo se carga una sola vez. En la nube, el mismo `process` lo invocará Cloud Tasks.
"""

import logging
import signal
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import torch
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from stemlab_api.config import Settings
from stemlab_api.models import Job
from stemlab_api.repository import SqliteTrackRepository
from stemlab_api.storage import Storage, open_local

from .engine import EnginePool
from .instruments import InstrumentDetector
from .power import set_power_saving
from .process import Cancelled, ChooseEngine, analyze_saved, preview_instruments, process

logger = logging.getLogger("stemlab_worker")

MAX_ATTEMPTS = 3
# Sin noticias en este plazo, el worker murió. Cada segmento informa a los pocos segundos.
ABANDONED = timedelta(minutes=10)


class WorkerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="STEMLAB_WORKER_", env_file=".env", extra="ignore")

    models_dir: Path = Path("./models")
    poll_seconds: float = 1
    # Sin valor, decide PyTorch. `stemlab-measure` busca el más rápido y lo guarda en .env.
    threads: int | None = Field(default=None, ge=1)


def run_next(
    choose: ChooseEngine,
    storage: Storage,
    repository: SqliteTrackRepository,
    detector: InstrumentDetector | None = None,
) -> Job | None:
    """Procesa un trabajo. Devuelve None si la cola está vacía."""
    job = repository.claim(datetime.now(UTC) - ABANDONED, MAX_ATTEMPTS)
    if job is None:
        return None
    logger.info("separando track=%s intento=%d", job.track_id, job.attempts)
    try:
        process(job, choose, storage, repository, repository, detector)
        logger.info("terminado track=%s", job.track_id)
    except Cancelled:
        logger.info("cancelado track=%s", job.track_id)
    except Exception:
        logger.exception("falló track=%s", job.track_id)
        repository.fail(job, "No se pudo separar la canción. Inténtalo de nuevo.")
    return job


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    settings = WorkerSettings()
    shared = Settings()
    if not (shared.data_dir / "stemlab.db").exists():
        # Sin esto, el worker vigilaría en silencio una cola vacía en otra carpeta.
        raise SystemExit(
            f"No hay datos de la API en {shared.data_dir.resolve()}. "
            "Arranca antes la API y copia .env.example a .env."
        )
    storage, repository = open_local(shared)
    if set_power_saving(False):
        logger.info("ahorro de energía de Windows desactivado para el motor")
    if settings.threads:
        torch.set_num_threads(settings.threads)
    engines = EnginePool(settings.models_dir)
    engines(["vocals"])  # El habitual se carga ya; el otro, cuando se pida.
    try:
        detector = InstrumentDetector(settings.models_dir)
    except Exception:
        # Sin conexión la primera vez, por ejemplo. Separar no depende de esto.
        logger.exception("no se pudo preparar el reconocimiento de instrumentos")
        detector = None
    # En local hay un solo worker: lo que siga en curso es de una sesión anterior.
    if resumed := repository.requeue_interrupted():
        logger.info("separaciones interrumpidas que se retoman: %d", resumed)

    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    logger.info("esperando trabajos")
    while not stop.is_set():
        if run_next(engines, storage, repository, detector):
            continue
        if detector and (pending := repository.next_without_instruments()):
            logger.info("reconociendo instrumentos track=%s", pending.id)
            # Una separación pedida mientras tanto tiene prioridad.
            preview_instruments(
                pending,
                engines(["vocals"]),
                detector,
                storage,
                repository,
                lambda: stop.is_set() or repository.has_queued(),
            )
            continue
        # Sin nada en cola, se completan las canciones de antes de existir los acordes.
        if pending := repository.next_without_harmony():
            logger.info("analizando acordes track=%s", pending.id)
            analyze_saved(pending, storage, repository)
        else:
            stop.wait(settings.poll_seconds)


if __name__ == "__main__":
    main()
