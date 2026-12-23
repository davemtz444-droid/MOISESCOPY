"""Pulso, compás, tonalidad y acordes, a partir de las pistas ya separadas.

La batería da el pulso, y la armonía se lee sin batería ni voz. El bajo se analiza aparte
porque casi siempre toca la fundamental: distingue, por ejemplo, Do de La menor.
"""

import warnings

import librosa
import numpy as np
from stemlab_api.models import Chord, Harmony, Key

_RATE = 22050
_HOP = 512
# El pulso necesita más resolución: 6 ms.
_BEAT_HOP = 128
# El detector señala el centro del ataque; el oído, su comienzo. Medido con golpes conocidos.
_LAG = 0.02
# Por debajo de este nivel respecto a la canción no hay armonía que leer.
_SILENCE_DB = -40

_QUALITIES = {"maj": (0, 4, 7), "min": (0, 3, 7), "7": (0, 4, 7, 10), "min7": (0, 3, 7, 10)}
# Las séptimas necesitan más evidencia: el modelo oye armónicos que se les parecen.
_QUALITY_COST = {"maj": 0.0, "min": 0.0, "7": 0.0, "min7": 0.03}

# Peso de cada acorde (semitonos sobre la tónica, menor o no) en su tonalidad.
_FUNCTIONS = {
    "major": {
        (0, False): 1.0,
        (7, False): 0.8,
        (5, False): 0.7,
        (9, True): 0.6,
        (2, True): 0.5,
        (4, True): 0.4,
        (10, False): 0.2,
    },
    "minor": {
        (0, True): 1.0,
        (7, False): 0.8,
        (5, True): 0.7,
        (8, False): 0.6,
        (3, False): 0.6,
        (10, False): 0.6,
        (7, True): 0.4,
    },
}


def analyze(
    harmonic: np.ndarray,
    rhythm: np.ndarray,
    bass: np.ndarray | None,
    sample_rate: int,
) -> Harmony | None:
    """Devuelve None si no hay un pulso que seguir."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # librosa avisa de tramos en silencio.
        rhythm, harmonic = _mono(rhythm, sample_rate), _mono(harmonic, sample_rate)
        bass = None if bass is None else _mono(bass, sample_rate)
        beats = _beats(rhythm, harmonic)
        if len(beats) < 8:
            return None
        chroma, loud = _chroma(harmonic, beats)
        low = None if bass is None else _chroma(bass, beats, fmin="C1", octaves=4)[0]
        scores, names = _score(chroma, low)
        kick = _low_energy(rhythm, beats)

    # Primero sin compás; con esos acordes se deduce, y con él se afinan los cambios.
    path = _decode(scores, None, 0)
    meter, downbeat = _meter(path, kick)
    path = _decode(scores, meter, downbeat)
    chords = _merge(path, names, loud, beats)
    if not chords:
        return None
    return Harmony(
        beats=[round(float(t), 3) for t in beats],
        meter=meter,
        downbeat=downbeat,
        key=_key(chords),
        chords=chords,
    )


def _mono(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    return librosa.resample(samples.mean(axis=0), orig_sr=sample_rate, target_sr=_RATE)


def _beats(rhythm: np.ndarray, harmonic: np.ndarray) -> np.ndarray:
    drums, music = _onsets(rhythm), _onsets(harmonic)
    # Una canción sin batería también tiene pulso: el rasgueo o el piano lo marcan.
    if np.sqrt(np.mean(rhythm**2)) < 0.1 * np.sqrt(np.mean(harmonic**2)):
        drums = music
    # El instrumental cuenta un poco siempre, por las partes donde calla la batería.
    _, frames = librosa.beat.beat_track(
        onset_envelope=drums + 0.25 * music,
        sr=_RATE,
        hop_length=_BEAT_HOP,
        start_bpm=110,
        tightness=200,
        trim=False,
    )
    if len(frames) < 8:
        return np.array([])
    frames = _double_if_half(frames, drums)
    beats = librosa.frames_to_time(frames, sr=_RATE, hop_length=_BEAT_HOP) - _LAG
    return _extend(beats, len(rhythm) / _RATE)


def _onsets(samples: np.ndarray) -> np.ndarray:
    envelope = librosa.onset.onset_strength(y=samples, sr=_RATE, hop_length=_BEAT_HOP)
    return envelope / (envelope.std() + 1e-9)


def _extend(beats: np.ndarray, duration: float) -> np.ndarray:
    """Continúa la rejilla, con el tempo de cada extremo, hasta cubrir la canción."""
    first, last = np.median(np.diff(beats[:9])), np.median(np.diff(beats[-9:]))
    before = np.arange(beats[0] - first, 0, -first)[::-1]
    after = np.arange(beats[-1] + last, duration - 0.1, last)
    return np.concatenate([before, np.maximum(0, beats), after])


def _double_if_half(frames: np.ndarray, onsets: np.ndarray) -> np.ndarray:
    """En canciones rápidas se sigue un golpe de cada dos. Si los intermedios son igual de
    fuertes (bombo y caja alternados), son pulsos."""

    def strength(at: np.ndarray) -> float:
        near = [onsets[max(0, f - 4) : f + 5].max(initial=0) for f in at]
        return float(np.median(near))

    middles = (frames[:-1] + frames[1:]) // 2
    doubled_bpm = 120 * _RATE / _BEAT_HOP / float(np.median(np.diff(frames)))
    if doubled_bpm > 200 or strength(middles) < 0.45 * strength(frames):
        return frames
    return np.sort(np.concatenate([frames, middles]))


def _segments(beats: np.ndarray) -> np.ndarray:
    return librosa.time_to_frames(beats, sr=_RATE, hop_length=_HOP)


def _chroma(
    samples: np.ndarray, beats: np.ndarray, fmin: str = "C2", octaves: int = 6
) -> tuple[np.ndarray, np.ndarray]:
    """Energía de las 12 notas en cada pulso, y si el pulso suena."""
    # Tres bandas por semitono: la afinación de la grabación es la que más concentra la energía.
    spectrum = np.abs(
        librosa.cqt(
            samples,
            sr=_RATE,
            hop_length=_HOP,
            fmin=librosa.note_to_hz(fmin) * 2 ** (-1 / 36),
            n_bins=36 * octaves,
            bins_per_octave=36,
        )
    )
    totals = spectrum.sum(axis=1).reshape(-1, 3)
    tuning = int((totals**2).sum(axis=0).argmax())
    if tuning != 1:  # Centra cada semitono en su banda central.
        spectrum = np.roll(spectrum, 1 - tuning, axis=0)
    spectrum = spectrum.reshape(12 * octaves, 3, -1)[:, 1]
    # La compresión evita que una nota fuerte tape al resto del acorde.
    level = librosa.amplitude_to_db(spectrum, ref=np.max, top_db=60) / 60 + 1
    chroma = level.reshape(octaves, 12, -1).sum(axis=0)
    frames = _segments(beats)
    before = int(frames[0] > 0)  # `sync` añade el tramo anterior al primer pulso.
    synced = librosa.util.sync(chroma, frames, aggregate=np.median)[:, before:]
    energy = librosa.feature.rms(y=samples, hop_length=_HOP)[0]
    energy = librosa.util.sync(energy[None], frames, aggregate=np.median)[0, before:]
    loud = librosa.amplitude_to_db(energy, ref=max(energy.max(), 1e-6)) > _SILENCE_DB
    synced = synced[:, : len(beats)] - synced[:, : len(beats)].min(axis=0)
    return synced / (np.linalg.norm(synced, axis=0) + 1e-9), loud[: len(beats)]


def _low_energy(rhythm: np.ndarray, beats: np.ndarray) -> np.ndarray:
    """Golpe grave (bombo) en cada pulso."""
    spectrum = np.abs(librosa.stft(rhythm, n_fft=2048, hop_length=_HOP))
    low = np.log1p(spectrum[: int(120 * 2048 / _RATE) + 1].sum(axis=0))
    flux = np.maximum(0, np.diff(low, prepend=low[:1]))
    frames = _segments(beats)
    hits = np.array([flux[max(0, f - 2) : f + 4].max(initial=0) for f in frames])
    return hits / (hits.std() + 1e-9)


def _score(chroma: np.ndarray, low: np.ndarray | None) -> tuple[np.ndarray, list[tuple[int, str]]]:
    names, rows = [], []
    for quality, intervals in _QUALITIES.items():
        for root in range(12):
            template = np.zeros(12)
            for interval in intervals:
                template[(root + interval) % 12] = 1
            # Contraste: también cuenta en contra lo que suena fuera del acorde.
            template -= template.mean()
            template /= np.linalg.norm(template)
            row = template @ (chroma - chroma.mean(axis=0)) - _QUALITY_COST[quality]
            if low is not None:
                row = row + 0.35 * low[root] + 0.08 * low[(root + 7) % 12]
            names.append((root, quality))
            rows.append(row)
    return np.array(rows), names


def _decode(scores: np.ndarray, meter: int | None, downbeat: int) -> np.ndarray:
    """Viterbi: cambiar de acorde cuesta, y menos en el primer tiempo del compás."""
    states, length = scores.shape
    best = scores[:, 0].copy()
    previous = np.zeros((length, states), dtype=int)
    for i in range(1, length):
        place = None if meter is None else (i - downbeat) % meter
        cost = 0.35 if place is None else 0.2 if place == 0 else 0.35 if place == 2 else 0.6
        leader = int(best.argmax())
        jump = best[leader] - cost
        stay = best >= jump
        previous[i] = np.where(stay, np.arange(states), leader)
        best = np.where(stay, best, jump) + scores[:, i]
    path = np.zeros(length, dtype=int)
    path[-1] = int(best.argmax())
    for i in range(length - 1, 0, -1):
        path[i - 1] = previous[i, path[i]]
    return path


def _meter(path: np.ndarray, kick: np.ndarray) -> tuple[int, int]:
    """Compás de 3 o 4 y su primer tiempo: donde caen los cambios de acorde y el bombo."""
    changes = np.zeros(len(path))
    changes[1:] = path[1:] != path[:-1]
    strength = changes / (changes.mean() + 1e-9) + 0.5 * kick

    def contrast(meter: int, phase: int) -> float:
        on = strength[phase::meter]
        return float((on.mean() - strength.mean()) * np.sqrt(len(on)))

    options = {(m, p): contrast(m, p) for m in (4, 3) for p in range(m)}
    return max(options, key=options.get)


def _key(chords: list[Chord]) -> Key:
    """La tonalidad donde mejor encajan los acordes. El primero y el último suelen ser la tónica."""

    def fit(tonic: int, mode: str) -> float:
        weights = _FUNCTIONS[mode]

        def weight(chord: Chord) -> float:
            minor = chord.quality.startswith("min")
            return weights.get(((chord.root - tonic) % 12, minor), 0)

        total = sum(chord.end - chord.start for chord in chords)
        inside = sum((chord.end - chord.start) * weight(chord) for chord in chords) / total
        return inside + 0.05 * (weight(chords[0]) == 1) + 0.1 * (weight(chords[-1]) == 1)

    tonic, mode = max(((t, m) for t in range(12) for m in _FUNCTIONS), key=lambda k: fit(*k))
    return Key(tonic=tonic, mode=mode)


def _merge(
    path: np.ndarray, names: list[tuple[int, str]], loud: np.ndarray, beats: np.ndarray
) -> list[Chord]:
    chords: list[Chord] = []
    for index, state in enumerate(path):
        if not loud[index]:
            continue
        root, quality = names[state]
        last = chords[-1] if chords else None
        if last and last.end == index and (last.root, last.quality) == (root, quality):
            last.end = index + 1
        else:
            chords.append(Chord(start=index, end=index + 1, root=root, quality=quality))
    return chords
