# Arquitectura

```
Navegador ──REST + token──▶ FastAPI (Cloud Run, CPU) ──▶ Firestore
    │                            │
    │ PUT/GET con URL firmada    └──▶ Cloud Tasks ──▶ Worker GPU (Cloud Run, L4)
    ▼                                                      │
Cloud Storage ◀──────────── lee original, escribe stems ───┘
```

El audio nunca pasa por la API en la nube. El navegador consulta el estado de cada trabajo.

## Qué es local y qué irá en la nube

| Pieza | Hoy (local) | Nube (Fase 5) |
|---|---|---|
| Frontend | Vite | Netlify |
| API | uvicorn | Cloud Run sin GPU |
| Archivos | Disco, URLs firmadas con HMAC | Cloud Storage, URLs firmadas |
| Datos | SQLite | Firestore |
| Identidad | Usuario único, sin verificar | Firebase Authentication |
| Cola | No existe (Fase 3) | Cloud Tasks |
| Separación | No existe (Fase 2) | Cloud Run con GPU |

`Storage` y `TrackRepository` son los contratos que se reimplementan. La API se niega a arrancar
con `STEMLAB_ENVIRONMENT=production` mientras la autenticación sea la local.

## Flujo de carga (implementado)

1. `POST /v1/tracks` valida extensión y tamaño, y devuelve una URL firmada para esa clave y tamaño.
2. El navegador hace `PUT` a esa URL. No puede superar el tamaño ni reemplazar un objeto existente.
3. `POST /v1/tracks/{id}/complete` comprueba la firma del archivo, lo decodifica entero, mide su
   duración real y calcula la forma de onda. Si no es válido, se borra.

Las cargas nunca confirmadas se purgan al arrancar pasadas 24 horas. En la nube lo hará una regla
de ciclo de vida del bucket.

## Decisiones

**Servicio GPU con Cloud Tasks en vez de Cloud Run Jobs.** Cada ejecución de un Job arranca un
contenedor y carga el modelo. Un servicio con concurrencia 1 lo reutiliza entre canciones seguidas
y baja a cero al quedar inactivo. Cloud Tasks aporta reintentos y límite de ritmo. `max-instances`
acota el gasto. Se confirmará midiendo en la Fase 5.

**Motor intercambiable.** El worker será un paquete aparte: PyTorch no entrará en la API. Su
contrato recibirá un archivo y devolverá un archivo por stem, más el progreso. Los nombres de los
stems los declarará el modelo, así que pasar de cuatro a seis no exigirá rehacer nada.

**Reproductor.** Hoy es un elemento `<audio>`, suficiente para una pista. Cuatro pistas
sincronizadas a nivel de muestra necesitan Web Audio (Fase 4).

## Seguridad

- Toda consulta filtra por `owner_id`; lo ajeno responde 404 y las claves cuelgan de `users/{id}/`.
- FFmpeg procesa archivos de terceros: demuxer forzado, solo protocolo `file` y tiempos límite.
- Los registros no incluyen firmas ni nombres de archivo.
- Pendiente: límite de peticiones y cuota por usuario (Fase 5).

## Costos

Todo lo local es gratis. En la nube, la GPU es el costo dominante.

- **GPU L4 en Cloud Run:** 0,0001867 USD/s sin redundancia zonal, unos 0,67 USD/h
  ([precios](https://cloud.google.com/run/pricing)). Se suman CPU y memoria: mínimo
  [4 CPU y 16 GiB](https://docs.cloud.google.com/run/docs/configuring/services/gpu).
- **Por canción:** suponiendo entre 1 y 2 minutos facturados, 0,011 a 0,022 USD solo de GPU. Es una
  hipótesis, no una medición. Se cobra toda la vida de la instancia, también arranque e inactividad.
- **Almacenamiento:** cuatro stems WAV de 4 minutos ocupan unos 160 MB. Conviene caducidad o guardar
  FLAC y convertir al exportar.

Antes de desplegar: alerta de presupuesto, `max-instances` bajo y cuota por usuario.

## Riesgos

1. **Licencia de los pesos.** El más importante; ver [modelos y licencias](MODELOS-Y-LICENCIAS.md).
2. **Derechos de los usuarios sobre lo que suben.** Hacen falta términos de uso y un procedimiento
   de retirada antes de abrir al público. Requiere asesoría legal.
3. **Cuota de GPU.** Google puede exigir solicitarla y tardar en concederla.
4. **Arranque en frío** del worker: se mitiga incluyendo los pesos en la imagen.
