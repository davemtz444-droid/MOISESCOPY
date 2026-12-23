"""Equivalente local de las URLs firmadas de Cloud Storage. La firma es la autorización."""

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse

from ..errors import NotFound
from ..signing import UrlSigner
from ..storage import LocalStorage

_MEDIA_TYPES = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac"}


def build_router(storage: LocalStorage, signer: UrlSigner) -> APIRouter:
    router = APIRouter(prefix=LocalStorage.ROUTE, include_in_schema=False)

    @router.put("/{key:path}")
    async def upload(key: str, request: Request):
        params = signer.verify("PUT", request.url.path, dict(request.query_params))
        await storage.receive(key, int(params["size"]), request.stream())
        return Response(status_code=204)

    @router.get("/{key:path}")
    def download(key: str, request: Request):
        params = signer.verify("GET", request.url.path, dict(request.query_params))
        path = storage.path(key)
        if not path.is_file():
            raise NotFound("El archivo ya no existe.")
        return FileResponse(
            path,
            filename=params.get("filename"),
            media_type=_MEDIA_TYPES.get(path.suffix, "application/octet-stream"),
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private"},
        )

    return router
