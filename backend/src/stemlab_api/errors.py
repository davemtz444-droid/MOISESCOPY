"""Errores de dominio. `code` es estable para el cliente; `message` se muestra al usuario."""


class AppError(Exception):
    status = 400
    code = "bad_request"

    def __init__(self, message: str, *, code: str | None = None):
        super().__init__(message)
        self.message = message
        self.code = code or self.code


class NotFound(AppError):
    status = 404
    code = "not_found"


class Conflict(AppError):
    status = 409
    code = "conflict"


class Forbidden(AppError):
    status = 403
    code = "forbidden"


class TooLarge(AppError):
    status = 413
    code = "file_too_large"


class InvalidAudio(AppError):
    status = 422
    code = "invalid_audio"
