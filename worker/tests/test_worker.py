import io
import sqlite3
import subprocess
import sys
import wave
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from stemlab_api.config import Settings
from stemlab_api.main import create_app
from stemlab_api.repository import SqliteTrackRepository
from stemlab_api.storage import open_local

from stemlab_worker import harmony
from stemlab_worker.engine import EnginePool
from stemlab_worker.instruments import InstrumentDetector
from stemlab_worker.main import WorkerSettings, run_next
from stemlab_worker.measure import save_threads
from stemlab_worker.power import set_power_saving
from stemlab_worker.process import analyze_saved, preview_instruments, write_wav

MODELS = Path(__file__).parent.parent / "models"


VOICE = {"stems": ["vocals"]}


class SplitEngine:
    """Doble de prueba para la cola y los archivos; no es un separador."""

    name = "doble"
    stems = ("other", "vocals")
    sample_rate = 44100

    def __init__(self, gain=0.75, before=lambda: None):
        self.gain, self.before = gain, before

    def separate(self, mix, on_progress):
        self.before()
        on_progress(0.5)
        return np.stack([mix * 0, mix * self.gain])


@pytest.fixture
def world(tmp_path):
    settings = Settings(_env_file=None, data_dir=tmp_path / "data", allowed_hosts=["testserver"])
    with TestClient(create_app(settings)) as client:
        client.storage, client.repository = open_local(settings)
        client.root = settings.data_dir / "objects"
        yield client


@pytest.fixture
def track(world, tmp_path):
    path = tmp_path / "x.flac"
    # Acorde con graves y agudos, a 48 kHz para forzar la conversión de frecuencia.
    source = "aevalsrc='0.3*sin(2*PI*80*t)+0.3*sin(2*PI*900*t)':s=48000:d=3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, str(path)], check=True)
    data = path.read_bytes()
    body = {"filename": "Canción.flac", "size_bytes": len(data)}
    created = world.post("/v1/tracks", json=body).json()
    world.put(created["upload"]["url"], content=data)
    url = f"/v1/tracks/{created['track']['id']}"
    assert world.post(f"{url}/complete").status_code == 200
    return url


def run(world, engine):
    return run_next(lambda _: engine, world.storage, world.repository)


def read_wav(data):
    with wave.open(io.BytesIO(data)) as file:
        raw = np.frombuffer(file.readframes(file.getnframes()), "u1").reshape(-1, 3)
        wide = np.zeros((len(raw), 4), "u1")
        wide[:, 1:] = raw
        values = wide.view("<i4").reshape(-1, file.getnchannels()) / 2**31
        return file.getparams(), values.T


def test_full_cycle(world, track):
    assert world.get(track).json()["separation"] is None
    assert world.get(f"{track}/stems").json()["error"]["code"] == "not_separated"
    response = world.post(f"{track}/separate", json=VOICE)
    assert response.status_code == 202
    assert response.json()["separation"]["status"] == "queued"
    run(world, SplitEngine())
    job = world.get("/v1/tracks").json()[0]["separation"]
    assert (job["status"], job["progress"], job["stems"]) == ("succeeded", 1, ["vocals", "other"])

    stems = world.get(f"{track}/stems").json()
    params, samples = read_wav(world.get(stems[0]["playback"]["url"]).content)
    assert (params.sampwidth, params.framerate, params.nchannels) == (3, 44100, 2)
    assert params.nframes == pytest.approx(3 * 44100, abs=50)
    assert np.abs(samples).max() == pytest.approx(0.45, abs=0.02)
    assert max(stems[0]["waveform"]["peak"]) == pytest.approx(0.45, abs=0.02)
    disposition = world.get(stems[0]["download"]["url"]).headers["content-disposition"]
    assert "attachment" in disposition and "Canci%C3%B3n%20-%20Voz.wav" in disposition
    renamed = stems[0]["download"]["url"].replace("filename=Canci", "filename=Otra")
    assert world.get(renamed).status_code == 403


def test_loud_stems_keep_their_balance(world, track):
    world.post(f"{track}/separate", json=VOICE)
    run(world, SplitEngine(gain=4))
    stems = world.get(f"{track}/stems").json()
    loud, soft = (np.abs(read_wav(world.get(s["playback"]["url"]).content)[1]).max() for s in stems)
    assert loud == pytest.approx(1, abs=1e-4)
    assert loud / soft == pytest.approx(4 / 3, abs=0.01)


def test_requesting_twice_does_not_duplicate(world, track):
    world.post(f"{track}/separate", json=VOICE)
    world.post(f"{track}/separate", json=VOICE)
    assert run(world, SplitEngine())
    assert world.post(f"{track}/separate", json=VOICE).json()["separation"]["status"] == "succeeded"
    assert run(world, SplitEngine()) is None


def test_failure_is_reported_and_can_be_retried(world, track):
    world.post(f"{track}/separate", json=VOICE)
    run(world, SplitEngine(before=lambda: 1 / 0))
    job = world.get(track).json()["separation"]
    assert job["status"] == "failed" and "No se pudo separar" in job["error"]
    assert world.post(f"{track}/separate", json=VOICE).json()["separation"]["status"] == "queued"
    run(world, SplitEngine())
    assert world.get(track).json()["separation"]["status"] == "succeeded"


def test_deleting_cancels_and_leaves_nothing(world, track):
    world.post(f"{track}/separate", json=VOICE)
    run(world, SplitEngine(before=lambda: world.delete(track)))
    assert world.get(track).status_code == 404
    assert [p for p in world.root.rglob("*") if p.is_file()] == []


def test_dead_worker_is_replaced_and_cannot_overwrite(world, track):
    world.post(f"{track}/separate", json=VOICE)
    queue, now = world.repository, datetime.now(UTC)
    first = queue.claim(now - timedelta(minutes=10), 2)
    assert queue.claim(now - timedelta(minutes=10), 2) is None
    future = now + timedelta(minutes=10)
    second = queue.claim(future, 2)
    assert second.attempts == 2
    assert not queue.report(first, 0.9)
    assert queue.report(second, 0.1)
    assert queue.claim(future, 2) is None  # Agotó los intentos.
    assert world.get(track).json()["separation"]["status"] == "failed"


def separated(world, track, gain=0.75):
    world.post(f"{track}/separate", json=VOICE)
    run(world, SplitEngine(gain))
    urls = [s["playback"]["url"] for s in world.get(f"{track}/stems").json()]
    return [read_wav(world.get(url).content)[1] for url in urls]


def export_mix(world, track, **body):
    response = world.post(f"{track}/exports/mix", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_zip_contains_the_exact_stems(world, track):
    assert world.post(f"{track}/exports/zip").json()["error"]["code"] == "not_separated"
    separated(world, track)
    link = world.post(f"{track}/exports/zip").json()
    response = world.get(link["url"])
    assert "Canci%C3%B3n%20-%20pistas.zip" in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == ["Canción - Voz.wav", "Canción - Resto.wav"]
        stems = world.get(f"{track}/stems").json()
        for stem, name in zip(stems, archive.namelist(), strict=True):
            assert archive.read(name) == world.get(stem["playback"]["url"]).content


def test_mix_applies_gain_pan_and_master(world, track):
    a, b = separated(world, track)
    result = export_mix(
        world,
        track,
        channels={"vocals": {"gain": 0.5, "pan": -1}, "other": {"gain": 1.2, "pan": 0}},
        master=0.8,
    )
    assert result["attenuation_db"] == 0
    response = world.get(result["download"]["url"])
    assert int(response.headers["content-length"]) == len(response.content)
    params, mixed = read_wav(response.content)
    assert (params.sampwidth, params.framerate, params.nframes) == (3, 44100, a.shape[1])
    # Todo a la izquierda: la derecha se suma a la izquierda, como en Web Audio.
    left = 0.8 * (0.5 * (a[0] + a[1]) + 1.2 * b[0])
    assert np.abs(mixed[0] - left).max() < 1e-6
    assert np.abs(mixed[1] - 0.8 * 1.2 * b[1]).max() < 1e-6


def test_loud_mix_is_lowered_instead_of_clipped(world, track):
    a, _ = separated(world, track, gain=1.5)
    result = export_mix(world, track, channels={"vocals": {"gain": 2}}, master=1)
    expected = 20 * np.log10(np.abs(a).max() * 2) + 0.1
    assert result["attenuation_db"] == pytest.approx(expected, abs=0.06)
    _, mixed = read_wav(world.get(result["download"]["url"]).content)
    assert np.abs(mixed).max() == pytest.approx(10 ** (-0.1 / 20), abs=1e-4)


def test_mix_rejects_bad_requests(world, track):
    separated(world, track)
    url = f"{track}/exports/mix"
    silent = world.post(url, json={"channels": {"vocals": {"gain": 0}}})
    assert silent.json()["error"]["code"] == "silent"
    for channels in (
        {},
        {"zz": {"gain": 1}},
        {"vocals": {"gain": 9}},
        {"vocals": {"gain": 1, "pan": 2}},
    ):
        assert world.post(url, json={"channels": channels}).status_code in (400, 422)


def test_export_links_are_bound_to_their_content(world, track):
    separated(world, track)
    url = export_mix(world, track, channels={"vocals": {"gain": 1}})["download"]["url"]
    assert world.get(url.replace("%22vocals%22", "%22other%22")).status_code == 403
    assert world.get(url.replace("/mix?", "/zip?")).status_code == 403
    assert world.get(url.split("?")[0]).status_code == 403
    world.delete(track)
    assert world.get(url).status_code == 404


def test_restarting_resumes_interrupted_work(world, track):
    world.post(f"{track}/separate", json=VOICE)
    queue = world.repository
    queue.claim(datetime.now(UTC) - timedelta(minutes=10), 3)
    assert run(world, SplitEngine()) is None
    assert queue.requeue_interrupted() == 1
    assert run(world, SplitEngine())
    assert world.get(track).json()["separation"]["status"] == "succeeded"


def test_measured_threads_are_saved_without_losing_settings(tmp_path):
    env = tmp_path / ".env"
    env.write_text("# datos\nSTEMLAB_DATA_DIR=x\nSTEMLAB_WORKER_THREADS=2\n", encoding="utf-8")
    save_threads(env, 6)
    assert env.read_text(encoding="utf-8").splitlines() == [
        "# datos",
        "STEMLAB_DATA_DIR=x",
        "STEMLAB_WORKER_THREADS=6",
    ]
    assert WorkerSettings(_env_file=env).threads == 6


@pytest.mark.skipif(sys.platform != "win32", reason="solo existe en Windows")
def test_windows_accepts_the_power_mode():
    assert set_power_saving(True)
    assert set_power_saving(False)


def test_wav_header_is_44_bytes(tmp_path):
    write_wav(tmp_path / "a.wav", np.zeros((2, 100), np.float32), 44100)
    data = (tmp_path / "a.wav").read_bytes()
    assert data[36:40] == b"data" and len(data) == 44 + 100 * 6


def test_all_tracks_together_are_the_original(world, track):
    voice, rest = separated(world, track)
    original = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(next(world.root.rglob("source.flac")))]
        + ["-ar", "44100", "-f", "f32le", "-"],
        capture_output=True,
        check=True,
    ).stdout
    expected = np.frombuffer(original, "<f4")
    assert np.abs((voice + rest)[0] - expected).max() < 1e-6


def test_choosing_other_tracks_separates_again(world, track):
    separated(world, track)
    world.post(f"{track}/separate", json=VOICE)
    assert run(world, SplitEngine()) is None  # Las mismas: no se repite.

    class SixEngine(SplitEngine):
        stems = ("other", "guitar", "piano", "vocals")

        def separate(self, mix, on_progress):
            return np.stack([mix * gain for gain in (0.1, 0.2, 0.3, 0.4)])

    choice = {"stems": ["piano", "guitar", "piano"]}
    job = world.post(f"{track}/separate", json=choice).json()["separation"]
    assert (job["status"], job["requested"]) == ("queued", ["guitar", "piano"])
    run(world, SixEngine())
    assert world.get(track).json()["separation"]["stems"] == ["guitar", "piano", "other"]
    assert not list(world.root.rglob("stems/vocals.*"))
    peaks = [max(s["waveform"]["peak"]) for s in world.get(f"{track}/stems").json()]
    assert peaks == pytest.approx([0.12, 0.18, 0.3], abs=0.01)


def test_rejects_unknown_tracks(world, track):
    for stems in ([], ["flauta"], ["other"]):
        assert world.post(f"{track}/separate", json={"stems": stems}).status_code == 422


def test_databases_from_before_choosing_tracks_still_open(world, track, tmp_path):
    separated(world, track)
    database = world.root.parent / "stemlab.db"
    with sqlite3.connect(database) as db:
        db.execute("ALTER TABLE jobs DROP COLUMN requested")
    SqliteTrackRepository(database)
    job = world.get(track).json()["separation"]
    assert (job["status"], job["requested"]) == ("succeeded", ["vocals", "drums", "bass"])


@pytest.mark.skipif(len(list(MODELS.glob("*.th"))) < 2, reason="faltan los pesos")
def test_the_pool_picks_a_model_that_has_the_tracks():
    pool = EnginePool(MODELS)
    assert pool(["vocals", "bass"]).name == "htdemucs"
    assert pool(["vocals", "guitar"]).name == "htdemucs_6s"
    assert pool(["vocals"]) is pool(["drums"])


@pytest.mark.skipif(not list(MODELS.glob("*.th")), reason="faltan los pesos: arranca el worker")
def test_htdemucs_separates_bass_from_the_rest(world, track):
    world.post(f"{track}/separate", json={"stems": ["bass", "drums", "vocals"]})
    run_next(EnginePool(MODELS), world.storage, world.repository)
    stems = {s["name"]: s for s in world.get(f"{track}/stems").json()}
    assert set(stems) == {"vocals", "drums", "bass", "other"}

    def level(name, hertz):
        _, samples = read_wav(world.get(stems[name]["playback"]["url"]).content)
        spectrum = np.abs(np.fft.rfft(samples.mean(0)))
        return spectrum[int(hertz * samples.shape[1] / 44100)]

    assert level("bass", 80) > 10 * level("bass", 900)
    assert level("other", 900) > 10 * level("other", 80)


def song(bpm, chords, meter=4, rate=44100):
    """Bombo, bajo y acordes sintéticos con respuestas conocidas."""
    beat = 60 / bpm
    length = int((len(chords) * meter + 1) * beat * rate)
    drums, bass, pads = np.zeros((3, length))

    def add(track, start, seconds, wave_at):
        t = np.arange(int(seconds * rate)) / rate
        at = int(start * rate)
        track[at : at + len(t)] += wave_at(t)[: length - at]

    def tone(note):
        hz = 440 * 2 ** ((note - 69) / 12)
        return lambda t: sum(np.sin(2 * np.pi * hz * k * t) / k for k in (1, 2, 3)) * np.exp(-2 * t)

    for bar, (root, intervals) in enumerate(chords):
        for i in range(meter):
            level = 1.0 if i == 0 else 0.5
            hit = lambda t, v=level: v * np.sin(2 * np.pi * 60 * t) * np.exp(-30 * t)  # noqa: E731
            add(drums, (bar * meter + i) * beat, 0.2, hit)
        add(bass, bar * meter * beat, meter * beat, tone(36 + root))
        for interval in intervals:
            add(pads, bar * meter * beat, meter * beat, tone(60 + (root + interval) % 12))
    return [np.stack([x, x]).astype(np.float32) * 0.2 for x in (drums, bass, pads)]


def test_reads_tempo_meter_key_and_chords():
    major, minor, seventh = (0, 4, 7), (0, 3, 7), (0, 4, 7, 10)
    progression = [(0, major), (9, minor), (5, major), (7, seventh)] * 3 + [(0, major)]
    drums, bass, pads = song(100, progression)
    result = harmony.analyze(pads + bass, drums, bass, 44100)
    beats = np.array(result.beats)
    assert np.median(np.diff(beats)) == pytest.approx(0.6, abs=0.01)
    assert (result.meter, result.key.tonic, result.key.mode) == (4, 0, "major")
    # Un pulso puede sobrar al principio: se busca el acorde por el segundo en que suena.
    for bar, (root, intervals) in enumerate(progression):
        beat = int(np.searchsorted(beats, (bar * 4 + 1.5) * 0.6)) - 1
        chord = next(c for c in result.chords if c.start <= beat < c.end)
        names = {major: "maj", minor: "min", seventh: "7"}
        assert (chord.root, chord.quality) == (root, names[intervals])


def test_silence_has_no_harmony():
    silence = np.zeros((2, 44100 * 5), np.float32)
    assert harmony.analyze(silence, silence, None, 44100) is None


def test_songs_from_before_get_their_chords(world, track):
    separated(world, track)
    with sqlite3.connect(world.root.parent / "stemlab.db") as db:
        db.execute("ALTER TABLE tracks DROP COLUMN harmony")
    repository = SqliteTrackRepository(world.root.parent / "stemlab.db")
    assert world.get(track).json()["harmony"] is None
    assert world.get(f"{track}/harmony").status_code == 404
    pending = repository.next_without_harmony()
    assert pending.separation.stems == ["vocals", "other"]
    analyze_saved(pending, world.storage, repository)
    # Un tono fijo no tiene pulso: queda resuelto y no se vuelve a intentar.
    assert world.get(track).json()["harmony"] == "failed"
    assert repository.next_without_harmony() is None


class FakeDetector:
    """Doble de prueba: comprueba cuándo se busca, no qué se oye."""

    def __init__(self, preview=("drums",), look=None):
        self.result, self.look = preview, look

    def preview(self, mix, engine, interrupted, on_progress):
        on_progress(0.5)
        self.seen = self.look() if self.look else None
        return None if interrupted() else list(self.result)

    def find(self, separated, sample_rate):
        assert list(separated[0]) == ["other", "vocals"]
        return ["vocals", "accordion"]


def preview(world, track, detector, interrupted=lambda: False):
    pending = world.repository.next_without_instruments()
    assert pending.id in track
    args = (detector, world.storage, world.repository, interrupted)
    preview_instruments(pending, SplitEngine(), *args)


def test_instruments_are_previewed_then_refined(world, track):
    assert world.get(track).json()["instruments"] is None
    preview(world, track, FakeDetector(), interrupted=lambda: True)
    assert world.get(track).json()["instruments"] is None
    assert world.get(track).json()["listening"] is None
    detector = FakeDetector(look=lambda: world.get(track).json()["listening"])
    preview(world, track, detector)
    assert detector.seen == 0.5
    assert world.get(track).json()["listening"] is None
    assert world.get(track).json()["instruments"] == ["drums"]
    assert world.repository.next_without_instruments() is None

    assert not world.repository.has_queued()
    world.post(f"{track}/separate", json=VOICE)
    assert world.repository.has_queued()
    run_next(lambda _: SplitEngine(), world.storage, world.repository, FakeDetector())
    assert world.get(track).json()["instruments"] == ["vocals", "accordion"]


def test_failing_to_find_instruments_is_not_repeated(world, track):
    preview(world, track, None)  # Falla al usarse.
    assert world.get(track).json()["instruments"] == []
    assert world.repository.next_without_instruments() is None


@pytest.mark.skipif(not (MODELS / "yamnet.h5").exists(), reason="faltan los pesos de YAMNet")
def test_detector_handles_silence_and_very_short_audio():
    detector = InstrumentDetector(MODELS)
    for samples in (100, 4000, 44100 * 3):
        stems = {
            name: np.zeros((2, samples), np.float32)
            for name in ("drums", "bass", "other", "vocals")
        }
        assert detector.find([stems], 44100) == []


def test_old_library_gains_instruments_without_losing_songs(world, track):
    path = world.root.parent / "stemlab.db"
    with sqlite3.connect(path) as db:
        db.execute("ALTER TABLE tracks DROP COLUMN instruments")
    repository = SqliteTrackRepository(path)
    assert world.get(track).json()["instruments"] is None
    assert repository.next_without_instruments().id in track
