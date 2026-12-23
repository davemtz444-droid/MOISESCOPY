"""Mide la separación en este equipo y guarda en `.env` el número de hilos más rápido."""

import os
import time
from pathlib import Path

import numpy as np
import torch

from .engine import EnginePool
from .main import WorkerSettings
from .power import set_power_saving

_SECONDS = 7  # Algo menos que un segmento del modelo: una sola pasada.
_KEY = "STEMLAB_WORKER_THREADS"


def save_threads(env: Path, threads: int) -> None:
    lines = env.read_text(encoding="utf-8").splitlines() if env.exists() else []
    kept = [line for line in lines if not line.startswith(f"{_KEY}=")]
    env.write_text("\n".join([*kept, f"{_KEY}={threads}"]) + "\n", encoding="utf-8")


def main() -> None:
    engine = EnginePool(WorkerSettings().models_dir)(["vocals"])
    noise = np.random.default_rng(0).normal(0, 0.1, (2, _SECONDS * engine.sample_rate))
    audio = noise.astype(np.float32)

    def measure(label: str) -> float:
        started = time.perf_counter()
        engine.separate(audio, lambda _: None)
        elapsed = time.perf_counter() - started
        minutes = elapsed / _SECONDS * 4
        print(f"  {label:<30} {elapsed:6.1f} s   canción de 4 min: ~{minutes:.1f} min", flush=True)
        return elapsed

    default, logical = torch.get_num_threads(), os.cpu_count() or 1
    print(f"\nMidiendo ({default} hilos por defecto, {logical} procesadores lógicos)", flush=True)
    engine.separate(audio, lambda _: None)  # La primera pasada incluye preparativos.
    if set_power_saving(True):
        measure("Con ahorro de energía")
        set_power_saving(False)
    results = {}
    for threads in sorted({max(1, round(default * 0.6)), default, logical}):
        torch.set_num_threads(threads)
        # La mejor de dos: otro programa puede estorbar en una.
        results[threads] = min(measure(f"{threads} hilos") for _ in range(2))
    best = min(results, key=results.get)
    save_threads(Path(".env"), best)
    print(f"\nLo más rápido son {best} hilos. Guardado: STEMLAB los usará desde ahora.\n")


if __name__ == "__main__":
    main()
