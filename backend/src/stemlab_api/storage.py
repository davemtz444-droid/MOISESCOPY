"""Almacenamiento de objetos.

`Storage` es el contrato que implementará Google Cloud Storage en la Fase 5. La versión
local emite URLs firmadas propias, de modo que el cliente ya usa el flujo definitivo:
pedir URL, subir directamente y confirmar.
"""

import shutil
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO, Protocol
from uuid import uuid4

from .config import Settings
from .errors import Conflict, Forbidden, NotFound, TooLarge
from .models import SignedRequest
from .repository import SqliteTrackRepository
from .signing import UrlSigner


class Storage(Protocol):
    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest: ...
    def sign_download(self, key: str, ttl: int, filename: str = "") -> SignedRequest: ...
    def size(self, key: str) -> int | None: ...
    def read(self, key: str) -> bytes: ...
    def open(self, key: str) -> BinaryIO: ...
    def write(self, key: str, data: bytes) -> None: ...
    def write_file(self, key: str, source: Path) -> None: ...
    def delete_prefix(self, prefix: str) -> None: ...
    def local_copy(self, key: str): ...


class LocalStorage:
    ROUTE = "/v1/local-storage"

    def __init__(self, root: Path, signer: UrlSigner):
        self._root = root.resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._signer = signer

    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest:
        return self._signer.sign("PUT", f"{self.ROUTE}/{key}", ttl, {"size": str(size)})

    def sign_download(self, key: str, ttl: int, filename: str = "") -> SignedRequest:
        """Con `filename`, el navegador descarga el archivo con ese nombre."""
        params = {"filename": filename} if filename else {}
        return self._signer.sign("GET", f"{self.ROUTE}/{key}", ttl, params)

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

    def open(self, key: str) -> BinaryIO:
        try:
            return self.path(key).open("rb")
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
    signer = UrlSigner(settings.signing_secret.get_secret_value())
    return (
        LocalStorage(settings.data_dir / "objects", signer),
        SqliteTrackRepository(settings.data_dir / "stemlab.db"),
    )
