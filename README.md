# Pistea

Plataforma web de separación musical con IA. Proyecto independiente: no comparte código,
infraestructura ni datos con ningún otro.

**Estado:** funciona en local. Se suben canciones, se eligen las pistas (voz, batería, bajo,
guitarra o teclado), se separan de verdad con HTDemucs y se mezclan en una consola con faders. Al
subir una canción, reconoce qué instrumentos suenan: marca los que puede separar y avisa de los
demás. Todavía no hay cuentas ni nube.

El nombre visible es Pistea; los paquetes y variables internos conservan el original, `stemlab`,
para no romper instalaciones existentes.

> Los pesos de HTDemucs no tienen licencia comercial clara. Lee
> [modelos y licencias](docs/MODELOS-Y-LICENCIAS.md) antes de publicar o cobrar.

## Requisitos

- [uv](https://docs.astral.sh/uv/) (instala Python 3.12 si hace falta)
- Node.js 22 o posterior
- FFmpeg con `ffmpeg` y `ffprobe` en el `PATH`
- Unos 6 GB libres en Linux para PyTorch. La GPU NVIDIA es opcional: sin ella se usa la CPU

## Arrancar en local

```bash
node iniciar.mjs
```

Comprueba los requisitos, instala las dependencias y arranca todo. Al terminar muestra la
dirección que hay que abrir, normalmente <http://localhost:5173>. Se cierra con Ctrl+C. No funciona en Mac con Intel, que PyTorch ya no admite.

Si la separación va lenta, `node iniciar.mjs --medir` prueba varias configuraciones en ese equipo y
guarda la más rápida. Conviene cerrar antes Pistea.

### Por partes, para desarrollar

Terminal 1, API en el puerto 8000:

```bash
cd backend
uv sync
uv run uvicorn stemlab_api.main:create_app --factory --port 8000 --no-access-log
```

Terminal 2, worker de separación. Descarga cada modelo la primera vez que hace
falta y verifica su checksum:

```bash
cd worker
cp .env.example .env
uv sync
uv run stemlab-worker
```

Terminal 3, web en <http://localhost:5173>:

```bash
cd frontend
npm ci
npm run dev
```

Las opciones están en `backend/.env.example` y
`frontend/.env.example`. El audio y la base de datos se guardan en `backend/data/`.

`--no-access-log` es deliberado: el registro de uvicorn escribiría las firmas de las URLs
temporales. La API tiene su propio registro sin ellas.

## Comprobaciones

```bash
cd backend && uv run pytest && uv run ruff check . && uv run ruff format --check .
```

```bash
cd worker && uv run pytest && uv run ruff check . && uv run ruff format --check .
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
  export.py       mezcla en WAV y pistas en ZIP, en streaming
  signing.py      enlaces temporales firmados
  repository.py   contrato de persistencia + versión SQLite
  routes/         endpoints REST
worker/src/stemlab_worker/
  engine.py       contrato y elección del motor
  htdemucs.py     motor HTDemucs
  process.py      un trabajo: leer, separar y guardar
  main.py         bucle que toma trabajos de la cola
frontend/src/
  lib/            cliente de la API, cargas, reproductores y mezcla
  components/     interfaz
docs/             arquitectura, y modelos con sus licencias
```

## Fases

1. **Fundamentos** (hecha)
2. **Motor de audio** (hecha en CPU; falta probar en GPU)
3. **Integración** (hecha en local)
4. **Studio** (hecho, con exportación de la mezcla en WAV y de las pistas en ZIP)
5. Cuentas y nube: Firebase, Cloud Storage, GPU
6. Optimización: rendimiento, seguridad y costos

Ver [arquitectura](docs/ARQUITECTURA.md) y [modelos y licencias](docs/MODELOS-Y-LICENCIAS.md).
