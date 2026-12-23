"""Reconoce qué instrumentos suenan, con YAMNet (Google, Apache 2.0). No los separa.

YAMNet se publica para TensorFlow; aquí se reproduce su red, una MobileNet pequeña, en PyTorch.
"""

from collections.abc import Callable
from pathlib import Path

import h5py
import librosa
import numpy as np
import torch
from torch import nn

from .engine import Engine, Progress
from .weights import Weights, ensure_weights

WEIGHTS = Weights(
    name="yamnet",
    url="https://storage.googleapis.com/audioset/yamnet.h5",
    file="yamnet.h5",
    sha256="13c3308955bbfaef262f175ac9c40e47b134573a93984f009220dd7cc12a1744",
)

_RATE = 16000
_PATCH = 96  # Tramas de 10 ms.
_HOP = 48
# Canales de salida y paso de cada bloque separable.
_LAYERS = [(64, 1), (128, 2), (128, 1), (256, 2), (256, 1), (512, 2)]
_LAYERS += [(512, 1)] * 5 + [(1024, 2), (1024, 1)]

# Voz, batería y bajo se reconocen por el volumen de su pista. Si no están, el modelo deja en ella
# solo residuos, muy por debajo de la mezcla.
_PRESENT_DB = -16
_LEVELS = ("vocals", "drums", "bass")
# Clases de YAMNet y puntuación mínima, ajustada con canciones de contenido conocido. Prudente:
# prefiere callar un instrumento a inventarlo.
_RULES: dict[str, tuple[tuple[int, ...], float]] = {
    "guitar": ((134, 135, 136, 138, 141), 0.15),
    "piano": ((148, 149), 0.25),
    "accordion": ((204,), 0.5),
    "organ": ((150, 151, 152), 0.4),
    "synth": ((153,), 0.15),
    "banjo": ((142,), 0.5),
    "brass": ((180, 181, 182, 183), 0.3),
    "sax": ((192,), 0.3),
    "strings": ((184, 185, 186, 188), 0.2),
    "flute": ((191,), 0.25),
    "clarinet": ((193,), 0.4),
    "harmonica": ((203,), 0.7),
    "marimba": ((175,), 0.25),
    "harp": ((194,), 0.4),
}
# No se busca percusión latina: en las pruebas, YAMNet no la distingue de una batería.

# Al subir una canción se separan solo unos fragmentos: en la mezcla entera YAMNet apenas distingue
# instrumentos, y separarla completa tardaría minutos.
_EXCERPTS = (0.15, 0.38, 0.62, 0.85)
# Con el desplazamiento que añade Demucs, el máximo que resuelve en una sola pasada.
_EXCERPT_SECONDS = 5.3


class _Same(nn.Conv2d):
    """Convolución con el relleno de TensorFlow, que con paso 2 no es simétrico."""

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        pads = []
        for size, kernel, stride in zip(
            reversed(x.shape[2:]), reversed(self.kernel_size), reversed(self.stride), strict=True
        ):
            total = max(0, (-(-size // stride) - 1) * stride + kernel - size)
            pads += [total // 2, total - total // 2]
        return super().forward(nn.functional.pad(x, pads))


def _block(inputs: int, outputs: int, kernel: int, stride: int = 1, groups: int = 1):
    return [
        _Same(inputs, outputs, kernel, stride, groups=groups, bias=False),
        nn.BatchNorm2d(outputs, eps=1e-4),
        nn.ReLU(),
    ]


def _load(path: Path) -> nn.Module:
    layers = _block(1, 32, 3, 2)
    names = ["layer1/conv"]
    channels = 32
    for index, (outputs, stride) in enumerate(_LAYERS, start=2):
        layers += _block(channels, channels, 3, stride, groups=channels)
        layers += _block(channels, outputs, 1)
        names += [f"layer{index}/depthwise_conv", f"layer{index}/pointwise_conv"]
        channels = outputs
    model = nn.Sequential(*layers, nn.AdaptiveAvgPool2d(1), nn.Flatten(), nn.Linear(1024, 521))

    with h5py.File(path) as file, torch.no_grad():

        def read(group: str, name: str) -> torch.Tensor:
            return torch.from_numpy(file[f"{group}/{group}/{name}:0"][()])

        for index, name in enumerate(names):
            conv, norm = model[index * 3], model[index * 3 + 1]
            depthwise = "depthwise" in name
            kernel = read(name, "depthwise_kernel" if depthwise else "kernel")
            conv.weight.copy_(kernel.permute((2, 3, 0, 1) if depthwise else (3, 2, 0, 1)))
            norm.bias.copy_(read(f"{name}/bn", "beta"))
            norm.running_mean.copy_(read(f"{name}/bn", "moving_mean"))
            norm.running_var.copy_(read(f"{name}/bn", "moving_variance"))
        model[-1].weight.copy_(read("logits", "kernel").T)
        model[-1].bias.copy_(read("logits", "bias"))
    return model.eval()


class InstrumentDetector:
    def __init__(self, models_dir: Path):
        self._model = _load(ensure_weights(WEIGHTS, models_dir))
        self._mel = librosa.filters.mel(
            sr=_RATE, n_fft=512, n_mels=64, fmin=125, fmax=7500, htk=True, norm=None
        ).astype(np.float32)

    def scores(self, samples: np.ndarray, sample_rate: int) -> np.ndarray:
        """Probabilidad de cada sonido en cada medio segundo: [tramos, 521]."""
        audio = librosa.resample(samples.mean(axis=0), orig_sr=sample_rate, target_sr=_RATE)
        # Volumen parejo: las canciones masterizadas bajo no deben puntuar menos.
        peak = float(np.abs(audio).max(initial=0))
        if peak < 1e-3 or len(audio) < 400:
            return np.zeros((0, 521), np.float32)
        audio = audio * (0.5 / peak)
        frames = librosa.util.frame(audio, frame_length=400, hop_length=160)
        window = np.hanning(401)[:-1].astype(np.float32)[:, None]
        spectrum = np.abs(np.fft.rfft(frames * window, n=512, axis=0)).astype(np.float32)
        features = np.log(self._mel @ spectrum + 0.001).T
        count = 1 + (len(features) - _PATCH) // _HOP
        if count < 1:
            return np.zeros((0, 521), np.float32)
        patches = np.stack([features[i * _HOP : i * _HOP + _PATCH] for i in range(count)])
        with torch.inference_mode():
            batches = torch.from_numpy(patches)[:, None].split(64)
            return torch.cat([self._model(batch).sigmoid() for batch in batches]).numpy()

    def find(self, separated: list[dict[str, np.ndarray]], sample_rate: int) -> list[str]:
        """Instrumentos que suenan en uno o varios fragmentos ya separados en pistas."""
        found = []
        for name in _LEVELS:
            levels = [_db(stems[name]) - _db(sum(stems.values())) for stems in separated]
            audible = [_db(stems[name]) > -60 for stems in separated]
            if any(ok and level > _PRESENT_DB for ok, level in zip(audible, levels, strict=True)):
                found.append(name)

        rest = [
            self.scores(sum(v for k, v in stems.items() if k not in _LEVELS), sample_rate)
            for stems in separated
        ]
        summary = _strongest(np.concatenate(rest))
        found += [
            name for name, (classes, least) in _RULES.items() if summary[[*classes]].max() >= least
        ]
        return found

    def preview(
        self,
        mix: np.ndarray,
        engine: Engine,
        interrupted: Callable[[], bool],
        on_progress: Progress,
    ) -> list[str] | None:
        """Reconoce los instrumentos a partir de fragmentos. None si se interrumpe."""
        length = int(_EXCERPT_SECONDS * engine.sample_rate)
        room = max(0, mix.shape[1] - length)
        starts = sorted({int(room * place) for place in _EXCERPTS}) if room > length else [0]
        separated = []
        for start in starts:
            if interrupted():
                return None
            output = engine.separate(mix[:, start : start + length], lambda _: None)
            separated.append(dict(zip(engine.stems, output, strict=True)))
            on_progress(len(separated) / len(starts))
        return self.find(separated, engine.sample_rate)


def _db(samples: np.ndarray) -> float:
    return 10 * float(np.log10(np.mean(np.square(samples, dtype=np.float64)) + 1e-12))


def _strongest(scores: np.ndarray) -> np.ndarray:
    """Media de los tramos donde más suena cada clase: un instrumento no toca todo el tiempo."""
    if len(scores) == 0:
        return np.zeros(521, np.float32)
    return np.sort(scores, axis=0)[-max(4, len(scores) // 5) :].mean(axis=0)
