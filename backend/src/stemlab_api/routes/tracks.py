from typing import Annotated

from fastapi import APIRouter, Depends, Request

from ..auth import User, current_user
from ..models import (
    CreatedTrack,
    CreateTrack,
    Harmony,
    Limits,
    MixExport,
    MixRequest,
    SeparateRequest,
    SignedRequest,
    Stem,
    Track,
    Waveform,
)
from ..service import TrackService


def get_service(request: Request) -> TrackService:
    return request.app.state.service


CurrentUser = Annotated[User, Depends(current_user)]
Service = Annotated[TrackService, Depends(get_service)]

# La dependencia a nivel de router protege también cualquier ruta que se añada después.
router = APIRouter(prefix="/v1", tags=["tracks"], dependencies=[Depends(current_user)])


@router.get("/limits")
def limits(service: Service) -> Limits:
    return service.limits()


@router.get("/tracks")
def list_tracks(user: CurrentUser, service: Service) -> list[Track]:
    return service.library(user)


@router.post("/tracks", status_code=201)
def create_track(body: CreateTrack, user: CurrentUser, service: Service) -> CreatedTrack:
    return service.create(user, body)


@router.get("/tracks/{track_id}")
def get_track(track_id: str, user: CurrentUser, service: Service) -> Track:
    return service.get(user, track_id)


@router.post("/tracks/{track_id}/complete")
def complete_track(track_id: str, user: CurrentUser, service: Service) -> Track:
    return service.complete(user, track_id)


@router.get("/tracks/{track_id}/harmony")
def get_harmony(track_id: str, user: CurrentUser, service: Service) -> Harmony:
    return service.harmony(user, track_id)


@router.get("/tracks/{track_id}/waveform")
def get_waveform(track_id: str, user: CurrentUser, service: Service) -> Waveform:
    return service.waveform(user, track_id)


@router.get("/tracks/{track_id}/playback")
def get_playback(track_id: str, user: CurrentUser, service: Service) -> SignedRequest:
    return service.playback(user, track_id)


@router.post("/tracks/{track_id}/separate", status_code=202)
def separate_track(
    track_id: str, user: CurrentUser, service: Service, body: SeparateRequest | None = None
) -> Track:
    return service.separate(user, track_id, body or SeparateRequest())


@router.get("/tracks/{track_id}/stems")
def get_stems(track_id: str, user: CurrentUser, service: Service) -> list[Stem]:
    return service.stems(user, track_id)


@router.post("/tracks/{track_id}/exports/zip")
def export_archive(track_id: str, user: CurrentUser, service: Service) -> SignedRequest:
    return service.request_archive(user, track_id)


@router.post("/tracks/{track_id}/exports/mix")
def export_mix(track_id: str, body: MixRequest, user: CurrentUser, service: Service) -> MixExport:
    return service.request_mix(user, track_id, body)


@router.delete("/tracks/{track_id}", status_code=204)
def delete_track(track_id: str, user: CurrentUser, service: Service) -> None:
    service.delete(user, track_id)
