"""Almacenamiento de objetos.

`Storage` es el contrato que implementará Google Cloud Storage en la Fase 5. La versión
local emite URLs firmadas propias, de modo que el cliente ya usa el flujo definitivo:
pedir URL, subir directamente y confirmar.
"""

import hashlib
import hmac
import json
import shutil
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol
from urllib.parse import quote, urlencode
from uuid import uuid4

from .config import Settings
from .errors import Conflict, Forbidden, NotFound, TooLarge
from .models import SignedRequest
from .repository import SqliteTrackRepository


class Storage(Protocol):
    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest: ...
    def sign_download(self, key: str, ttl: int, filename: str = "") -> SignedRequest: ...
    def size(self, key: str) -> int | None: ...
    def read(self, key: str) -> bytes: ...
    def write(self, key: str, data: bytes) -> None: ...
    def write_file(self, key: str, source: Path) -> None: ...
    def delete_prefix(self, prefix: str) -> None: ...
    def local_copy(self, key: str): ...


class LocalStorage:
    ROUTE = "/v1/local-storage"

    def __init__(self, root: Path, secret: str):
        self._root = root.resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._secret = secret.encode()

    # --- URLs firmadas ---

    def _signature(self, method: str, key: str, size: int, expires: int, filename: str) -> str:
        message = json.dumps([method, key, size, expires, filename]).encode()
        return hmac.new(self._secret, message, hashlib.sha256).hexdigest()

    def _sign(
        self, method: str, key: str, size: int, ttl: int, filename: str = ""
    ) -> SignedRequest:
        expires = int(time.time()) + ttl
        signature = self._signature(method, key, size, expires, filename)
        query = {"size": size, "expires": expires, "signature": signature}
        if filename:
            query["filename"] = filename
        return SignedRequest(
            method=method,
            url=f"{self.ROUTE}/{quote(key)}?{urlencode(query)}",
            expires_at=datetime.fromtimestamp(expires, UTC),
        )

    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest:
        return self._sign("PUT", key, size, ttl)

    def sign_download(self, key: str, ttl: int, filename: str = "") -> SignedRequest:
        """Con `filename`, el navegador descarga el archivo con ese nombre."""
        return self._sign("GET", key, 0, ttl, filename)

    def verify(
        self, method: str, key: str, size: int, expires: int, signature: str, filename: str = ""
    ) -> None:
        expected = self._signature(method, key, size, expires, filename)
        if not hmac.compare_digest(expected.encode(), signature.encode()):
            raise Forbidden("El enlace no es válido.")
        if expires < time.time():
            raise Forbidden("El enlace ha caducado.", code="link_expired")

    # --- Objetos ---

    def path(self, key: str) -> Path:
        path = (self._root / key).resolve()
        if not path.is_relative_to(self._root) or path == self._root:
            raise Forbidden("Ruta de almacenamiento no válida.")
        return path

    async def receive(self, key: str, size: int, chunks: AsyncIterator[bytes]) -> None:
        """Escribe una carga sin superar el tamaño firmado ni reemplazar un objeto existente."""
        target = self.path(key)
        if target.exists():
            raise Conflict("Este archivo ya se subió.")
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.{uuid4().hex}.part")
        received = 0
        try:
            with partial.open("wb") as file:
                async for chunk in chunks:
                    received += len(chunk)
                    if received > size:
                        raise TooLarge("El archivo es mayor de lo declarado.")
                    file.write(chunk)
            try:
                target.hardlink_to(partial)  # Atómico: falla si otra carga llegó antes.
            except FileExistsError as error:
                raise Conflict("Este archivo ya se subió.") from error
        finally:
            partial.unlink(missing_ok=True)

    def size(self, key: str) -> int | None:
        path = self.path(key)
        return path.stat().st_size if path.is_file() else None

    def read(self, key: str) -> bytes:
        try:
            return self.path(key).read_bytes()
        except FileNotFoundError as error:
            raise NotFound("El archivo ya no existe.") from error

    def write(self, key: str, data: bytes) -> None:
        path = self.path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def write_file(self, key: str, source: Path) -> None:
        path = self.path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, path)

    def delete_prefix(self, prefix: str) -> None:
        shutil.rmtree(self.path(prefix), ignore_errors=True)

    @contextmanager
    def local_copy(self, key: str) -> Iterator[Path]:
        """Ruta en disco del objeto. En la nube descargará a un temporal y lo borrará."""
        yield self.path(key)


def open_local(settings: Settings) -> tuple[LocalStorage, SqliteTrackRepository]:
    """Los proveedores locales, iguales para la API y para el worker."""
    return (
        LocalStorage(settings.data_dir / "objects", settings.signing_secret.get_secret_value()),
        SqliteTrackRepository(settings.data_dir / "stemlab.db"),
    )
