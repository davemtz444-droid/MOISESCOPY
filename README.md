# STEMLAB

Plataforma web de separación musical con IA. Proyecto independiente: no comparte código,
infraestructura ni datos con ningún otro.

**Estado: Fase 1 terminada.** Hoy se pueden subir canciones, validarlas, escucharlas y
gestionarlas en local. **La separación en stems todavía no existe** (Fase 2).

## Requisitos

- [uv](https://docs.astral.sh/uv/) (instala Python 3.12 si hace falta)
- Node.js 22 o posterior
- FFmpeg con `ffmpeg` y `ffprobe` en el `PATH`

## Arrancar en local

Terminal 1, API en el puerto 8000:

```bash
cd backend
uv sync
uv run uvicorn stemlab_api.main:create_app --factory --port 8000 --no-access-log
```

Terminal 2, web en <http://localhost:5173>:

```bash
cd frontend
npm ci
npm run dev
```

No hace falta configurar nada. Las opciones están en `backend/.env.example` y
`frontend/.env.example`. El audio y la base de datos se guardan en `backend/data/`.

`--no-access-log` es deliberado: el registro de uvicorn escribiría las firmas de las URLs
temporales. La API tiene su propio registro sin ellas.

## Comprobaciones

```bash
cd backend && uv run pytest && uv run ruff check . && uv run ruff format --check .
```

```bash
cd frontend && npm test && npm run build
```

## Estructura

```
backend/src/stemlab_api/
  main.py         ensamblado, errores y registro
  config.py       configuración por entorno
  auth.py         identidad (usuario único en local)
  service.py      casos de uso; no conoce HTTP ni proveedores
  audio.py        validación y forma de onda con FFmpeg
  storage.py      contrato de almacenamiento + versión en disco
  repository.py   contrato de persistencia + versión SQLite
  routes/         endpoints REST
frontend/src/
  lib/            cliente de la API, cola de cargas y reproductor
  components/     interfaz
docs/             arquitectura, y modelos con sus licencias
```

## Fases

1. **Fundamentos** (hecha)
2. Motor de audio: separación real en cuatro stems
3. Integración: trabajos asíncronos con estado real
4. Studio: pistas sincronizadas, solo, mute, volumen y exportación
5. Cuentas y nube: Firebase, Cloud Storage, GPU
6. Optimización: rendimiento, seguridad y costos

Ver [arquitectura](docs/ARQUITECTURA.md) y [modelos y licencias](docs/MODELOS-Y-LICENCIAS.md).
