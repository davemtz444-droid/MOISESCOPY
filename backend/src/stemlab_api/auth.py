"""Identidad de quien llama.

En local hay un único usuario y no se verifica nada; `Settings` impide arrancar así en
producción. En la Fase 5 `current_user` verificará el ID token de Firebase. El resto del
código ya recibe un `User` y filtra siempre por `owner_id`.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class User:
    id: str


def current_user() -> User:
    return User(id="local")
