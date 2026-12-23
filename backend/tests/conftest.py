import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from stemlab_api.config import Settings
from stemlab_api.main import create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "data",
        signing_secret="x" * 40,  # noqa: S106
        allowed_hosts=["testserver"],
        max_upload_bytes=5_000_000,
        max_duration_seconds=10,
    )


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as client:
        yield client


@pytest.fixture
def make_audio(tmp_path):
    """Genera audio real con FFmpeg."""

    def make(name: str, seconds: float = 2, *args: str, source: str | None = None) -> Path:
        path = tmp_path / name
        source = source or f"sine=frequency=440:sample_rate=44100:duration={seconds}"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, *args, str(path)],
            check=True,
        )
        return path

    return make


@pytest.fixture
def upload(client):
    """Recorre el flujo completo: crear, subir a la URL firmada y confirmar."""

    def run(path: Path, name: str | None = None):
        data = path.read_bytes()
        created = client.post(
            "/v1/tracks", json={"filename": name or path.name, "size_bytes": len(data)}
        )
        assert created.status_code == 201, created.text
        body = created.json()
        put = client.put(body["upload"]["url"], content=data)
        assert put.status_code == 204, put.text
        return client.post(f"/v1/tracks/{body['track']['id']}/complete")

    return run
