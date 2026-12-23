"""Descargas generadas al vuelo. La firma del enlace es la autorización."""

from collections.abc import Iterator
from itertools import chain
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ..models import MixRequest
from ..service import EXPORT_ROUTE, TrackService
from ..signing import UrlSigner


def _attachment(name: str, media_type: str, body: Iterator[bytes], size: int | None = None):
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    }
    if size is not None:
        headers["Content-Length"] = str(size)
    return StreamingResponse(body, media_type=media_type, headers=headers)


def build_router(service: TrackService, signer: UrlSigner) -> APIRouter:
    router = APIRouter(prefix=EXPORT_ROUTE, include_in_schema=False)

    @router.get("/{owner_id}/{track_id}/zip")
    def archive(owner_id: str, track_id: str, request: Request):
        signer.verify("GET", request.url.path, dict(request.query_params))
        name, body = service.open_archive(owner_id, track_id)
        return _attachment(name, "application/zip", body)

    @router.get("/{owner_id}/{track_id}/mix")
    def mix(owner_id: str, track_id: str, request: Request):
        params = signer.verify("GET", request.url.path, dict(request.query_params))
        settings = MixRequest.model_validate_json(params["mix"])
        name, size, header, blocks = service.open_mix(owner_id, track_id, settings)
        return _attachment(name, "audio/wav", chain([header], blocks), size)

    return router
