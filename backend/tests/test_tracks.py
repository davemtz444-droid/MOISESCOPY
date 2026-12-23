from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from stemlab_api import audio, auth
from stemlab_api.config import Settings


def stored_files(settings):
    return [p for p in (settings.data_dir / "objects").rglob("*") if p.is_file()]


def create(client, size=10, name="a.wav"):
    return client.post("/v1/tracks", json={"filename": name, "size_bytes": size}).json()


@pytest.mark.parametrize(
    ("name", "args", "codec"),
    [
        ("a.wav", ["-c:a", "pcm_s16le"], "pcm_s16le"),
        ("a.wav", ["-c:a", "pcm_s24le", "-ar", "96000", "-ac", "2"], "pcm_s24le"),
        ("a.wav", ["-c:a", "pcm_f32le"], "pcm_f32le"),
        ("a.mp3", ["-b:a", "192k", "-ac", "2"], "mp3"),
        ("a.flac", [], "flac"),
    ],
)
def test_supported_formats(client, upload, make_audio, name, args, codec):
    response = upload(make_audio(name, 2, *args), "Mi Canción." + name.split(".")[1].upper())
    assert response.status_code == 200, response.text
    track = response.json()
    assert track["title"] == "Mi Canción"
    assert track["status"] == "ready"
    assert track["audio"]["codec"] == codec
    assert track["audio"]["duration_seconds"] == pytest.approx(2, abs=0.06)
    assert "owner_id" not in track
    assert [t["id"] for t in client.get("/v1/tracks").json()] == [track["id"]]


def test_waveform_reflects_the_signal(client, upload, make_audio):
    # Un segundo de silencio y otro de seno con amplitud 0,5.
    source = "aevalsrc='if(gte(t,1),0.5*sin(2*PI*440*t),0)':s=44100:d=2"
    track = upload(make_audio("half.wav", source=source)).json()
    wave = client.get(f"/v1/tracks/{track['id']}/waveform").json()
    middle = len(wave["peak"]) // 2
    assert max(wave["peak"][: middle - 2]) == 0
    assert wave["peak"][middle + 10] == pytest.approx(0.5, abs=0.01)
    assert wave["rms"][middle + 10] == pytest.approx(0.354, abs=0.02)


def test_waveform_is_bounded_for_long_audio(client, upload, make_audio):
    track = upload(make_audio("long.wav", 9.5)).json()
    wave = client.get(f"/v1/tracks/{track['id']}/waveform").json()
    assert len(wave["peak"]) == len(wave["rms"]) == audio.WAVEFORM_BINS


def test_playback_supports_seeking(client, upload, make_audio):
    path = make_audio("a.wav")
    track = upload(path).json()
    url = client.get(f"/v1/tracks/{track['id']}/playback").json()["url"]
    assert client.get(url).content == path.read_bytes()
    partial = client.get(url, headers={"Range": "bytes=100-199"})
    assert partial.status_code == 206
    assert partial.content == path.read_bytes()[100:200]


@pytest.mark.parametrize("name", ["a.ogg", "a.exe", "sin_extension"])
def test_rejects_unsupported_extension(client, name):
    response = client.post("/v1/tracks", json={"filename": name, "size_bytes": 10})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "unsupported_format"


def test_rejects_declared_size_over_limit(client):
    response = client.post("/v1/tracks", json={"filename": "a.wav", "size_bytes": 5_000_001})
    assert response.status_code == 413


def test_rejects_upload_larger_than_signed(client, settings):
    created = create(client, size=10)
    assert client.put(created["upload"]["url"], content=b"x" * 11).status_code == 413
    assert stored_files(settings) == []


@pytest.mark.parametrize(
    ("name", "content"),
    [
        ("a.wav", b"esto no es audio" * 100),
        ("a.mp3", b"#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"),
        ("a.mp3", b"ID3" + b"\0" * 500),
        ("a.flac", b"fLaC" + b"\0" * 500),
        ("a.wav", b"RIFF\0\0\0\0WAVE"),
    ],
)
def test_rejects_fake_audio_and_removes_it(client, upload, settings, tmp_path, name, content):
    path = tmp_path / name
    path.write_bytes(content)
    response = upload(path)
    assert response.status_code == 422, response.text
    assert client.get("/v1/tracks").json() == []
    assert stored_files(settings) == []


def test_rejects_audio_renamed_to_another_format(upload, make_audio):
    assert upload(make_audio("a.mp3"), "a.wav").status_code == 422


def test_rejects_truncated_flac(upload, make_audio):
    path = make_audio("a.flac", 5)
    path.write_bytes(path.read_bytes()[: path.stat().st_size // 2])
    assert upload(path).status_code == 422


def test_duration_limits(upload, make_audio):
    assert upload(make_audio("l.mp3", 11)).json()["error"]["code"] == "audio_too_long"
    assert upload(make_audio("s.wav", 0.5)).json()["error"]["code"] == "audio_too_short"


def test_rejects_surround(upload, make_audio):
    response = upload(make_audio("a.wav", 2, "-ac", "6"))
    assert "6 canales" in response.json()["error"]["message"]


def test_complete_before_upload(client):
    created = create(client)
    response = client.post(f"/v1/tracks/{created['track']['id']}/complete")
    assert response.json()["error"]["code"] == "upload_missing"


def test_upload_cannot_replace_validated_file(client, make_audio):
    data = make_audio("a.wav").read_bytes()
    created = create(client, size=len(data))
    client.put(created["upload"]["url"], content=data)
    assert client.post(f"/v1/tracks/{created['track']['id']}/complete").status_code == 200
    assert client.put(created["upload"]["url"], content=b"otro").status_code == 409


def test_unexpected_failure_can_be_retried(settings, make_audio, monkeypatch):
    from stemlab_api.main import create_app

    data = make_audio("a.wav").read_bytes()
    with TestClient(create_app(settings), raise_server_exceptions=False) as client:
        created = create(client, size=len(data))
        client.put(created["upload"]["url"], content=data)
        url = f"/v1/tracks/{created['track']['id']}/complete"
        with monkeypatch.context() as patch:
            patch.setattr(audio, "analyze", lambda *a, **k: 1 / 0)
            response = client.post(url)
            assert response.status_code == 500
            assert response.json()["error"]["code"] == "internal"
        assert client.post(url).status_code == 200


def test_concurrent_analysis_is_claimed_once(client):
    service = client.app.state.service
    track_id = create(client)["track"]["id"]
    past = datetime.now(UTC) - timedelta(minutes=5)
    assert service._tracks.claim_analysis("local", track_id, past)
    assert not service._tracks.claim_analysis("local", track_id, past)
    # Un análisis abandonado se puede recuperar.
    assert service._tracks.claim_analysis("local", track_id, datetime.now(UTC))


def test_delete_removes_files(client, upload, make_audio, settings):
    track = upload(make_audio("a.wav")).json()
    assert len(stored_files(settings)) == 2
    assert client.delete(f"/v1/tracks/{track['id']}").status_code == 204
    assert stored_files(settings) == []
    assert client.get(f"/v1/tracks/{track['id']}").status_code == 404


def test_users_cannot_reach_each_others_tracks(client, upload, make_audio):
    track = upload(make_audio("a.wav")).json()
    client.app.dependency_overrides[auth.current_user] = lambda: auth.User(id="intruso")
    base = f"/v1/tracks/{track['id']}"
    assert client.get("/v1/tracks").json() == []
    for path in (base, f"{base}/waveform", f"{base}/playback"):
        assert client.get(path).status_code == 404
    assert client.post(f"{base}/complete").status_code == 404
    client.delete(base)  # Sin efecto: la canción debe seguir ahí.
    client.app.dependency_overrides.clear()
    assert client.get(base).status_code == 200


def test_signed_urls_cannot_be_forged(client, upload, make_audio):
    track = upload(make_audio("a.wav")).json()
    url = client.get(f"/v1/tracks/{track['id']}/playback").json()["url"]
    assert client.get(url.replace("source.wav", "waveform.json")).status_code == 403
    assert client.get(url[:-1] + ("0" if url[-1] != "0" else "1")).status_code == 403
    assert client.put(url, content=b"x").status_code == 403


def test_signed_urls_expire(client, settings):
    storage = client.app.state.service._storage
    response = client.get(storage.sign_download("users/local/x.wav", -1).url)
    assert response.json()["error"]["code"] == "link_expired"


def test_storage_stays_inside_its_root(client):
    storage = client.app.state.service._storage
    for key in ("../stemlab.db", "/etc/passwd", ""):
        with pytest.raises(Exception, match="no válida"):
            storage.path(key)


def test_abandoned_uploads_are_purged(client):
    service = client.app.state.service
    created = create(client)
    assert service.purge_stale_uploads() == 0
    service._settings.stale_upload_seconds = -1
    assert service.purge_stale_uploads() == 1
    assert client.get(f"/v1/tracks/{created['track']['id']}").status_code == 404


def test_unknown_hosts_are_rejected(client):
    assert client.get("/healthz", headers={"Host": "evil.example"}).status_code == 400


def test_local_auth_is_refused_in_production():
    with pytest.raises(ValueError, match="producción"):
        Settings(_env_file=None, environment="production")


def test_signing_secret_rules():
    assert len(Settings(_env_file=None, signing_secret="").signing_secret.get_secret_value()) > 32
    with pytest.raises(ValueError, match="32 caracteres"):
        Settings(_env_file=None, signing_secret="corta")  # noqa: S106
