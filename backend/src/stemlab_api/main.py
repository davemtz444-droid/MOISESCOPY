"""Ensamblado de la aplicación."""

import logging
import shutil
import time
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import Settings
from .errors import AppError
from .routes import exports, local_storage, tracks
from .service import TrackService
from .signing import UrlSigner
from .storage import open_local

logger = logging.getLogger("stemlab_api")


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

    missing = [tool for tool in ("ffmpeg", "ffprobe") if shutil.which(tool) is None]
    if missing:
        raise RuntimeError(f"Faltan programas necesarios: {', '.join(missing)}. Instala FFmpeg.")

    storage, repository = open_local(settings)
    signer = UrlSigner(settings.signing_secret.get_secret_value())
    service = TrackService(settings, storage, repository, repository, signer)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if purged := service.purge_stale_uploads():
            logger.info("cargas abandonadas eliminadas: %d", purged)
        yield

    app = FastAPI(title="STEMLAB API", version="0.1.0", lifespan=lifespan)
    app.state.service = service
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)

    @app.middleware("http")
    async def access_log(request: Request, call_next):
        # Sustituye al registro de uvicorn, que escribiría las firmas de las URLs.
        request_id = uuid4().hex[:12]
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            logger.exception("error no controlado request=%s", request_id)
            response = _error(
                500, "internal", f"Error interno. Inténtalo de nuevo. Referencia: {request_id}"
            )
        elapsed = (time.perf_counter() - started) * 1000
        logger.info(
            "%s %s %d %.0fms request=%s",
            request.method,
            request.url.path,
            response.status_code,
            elapsed,
            request_id,
        )
        response.headers["X-Request-Id"] = request_id
        return response

    @app.exception_handler(AppError)
    async def app_error(_: Request, error: AppError):
        return _error(error.status, error.code, error.message)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, error: RequestValidationError):
        fields = ", ".join(".".join(map(str, item["loc"])) for item in error.errors())
        return _error(422, "invalid_request", f"Datos no válidos: {fields}")

    @app.get("/healthz", tags=["health"])
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(tracks.router)
    app.include_router(local_storage.build_router(storage, signer))
    app.include_router(exports.build_router(service, signer))
    return app
