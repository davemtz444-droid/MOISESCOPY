"""Equivalente local de las URLs firmadas de Cloud Storage. La firma es la autorización."""

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse

from ..errors import NotFound
from ..storage import LocalStorage

_MEDIA_TYPES = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac"}


def build_router(storage: LocalStorage) -> APIRouter:
    router = APIRouter(prefix=LocalStorage.ROUTE, include_in_schema=False)

    @router.put("/{key:path}")
    async def upload(key: str, size: int, expires: int, signature: str, request: Request):
        storage.verify("PUT", key, size, expires, signature)
        await storage.receive(key, size, request.stream())
        return Response(status_code=204)

    @router.get("/{key:path}")
    def download(key: str, size: int, expires: int, signature: str, filename: str = ""):
        storage.verify("GET", key, size, expires, signature, filename)
        path = storage.path(key)
        if not path.is_file():
            raise NotFound("El archivo ya no existe.")
        return FileResponse(
            path,
            filename=filename or None,
            media_type=_MEDIA_TYPES.get(path.suffix, "application/octet-stream"),
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private"},
        )

    return router
