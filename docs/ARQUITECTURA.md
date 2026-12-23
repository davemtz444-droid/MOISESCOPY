# Arquitectura

```
Navegador ──REST + token──▶ FastAPI (Cloud Run, CPU) ──▶ Firestore
    │                            │
    │ PUT/GET con URL firmada    └──▶ Cloud Tasks ──▶ Worker GPU (Cloud Run, L4)
    ▼                                                      │
Cloud Storage ◀──────────── lee original, escribe stems ───┘
```

En la nube el audio no pasa por la API, salvo al exportar mezclas y ZIP. El navegador consulta el estado de cada trabajo.

## Qué es local y qué irá en la nube

| Pieza | Hoy (local) | Nube (Fase 5) |
|---|---|---|
| Frontend | Vite | Netlify |
| API | uvicorn | Cloud Run sin GPU |
| Archivos | Disco, URLs firmadas con HMAC | Cloud Storage, URLs firmadas |
| Datos | SQLite | Firestore |
| Identidad | Usuario único, sin verificar | Firebase Authentication |
| Cola | Tabla en SQLite | Cloud Tasks |
| Separación | Worker aparte, en CPU o GPU | Cloud Run con GPU |

`Storage`, `TrackRepository` y `JobQueue` son los contratos que se reimplementan. La API se niega a arrancar
con `STEMLAB_ENVIRONMENT=production` mientras la autenticación sea la local.

## Flujo de carga (implementado)

1. `POST /v1/tracks` valida extensión y tamaño, y devuelve una URL firmada para esa clave y tamaño.
2. El navegador hace `PUT` a esa URL. No puede superar el tamaño ni reemplazar un objeto existente.
3. `POST /v1/tracks/{id}/complete` comprueba la firma del archivo, lo decodifica entero, mide su
   duración real y calcula la forma de onda. Si no es válido, se borra.

Las cargas nunca confirmadas se purgan al arrancar pasadas 24 horas. En la nube lo hará una regla
de ciclo de vida del bucket.

## Flujo de separación (implementado)

1. `POST /v1/tracks/{id}/separate` encola con las pistas elegidas. Repetirlo no duplica; con
   otras pistas, la rehace.
2. El worker elige el modelo (el de seis stems solo si se pide guitarra o teclado), separa e informa del progreso tras cada segmento del modelo.
3. Lo no elegido va a «Resto», que es la mezcla menos lo pedido: todo junto suma el original.
   Guarda cada stem en WAV de 24 bits y 44,1 kHz, la frecuencia del modelo, con su forma de onda.
4. El navegador consulta el estado y pide los stems con `GET /v1/tracks/{id}/stems`.

Si un worker muere, otro retoma el trabajo a los 10 minutos, con un máximo de 3 intentos. Eliminar
la canción cancela su separación. Si un stem supera el máximo digital, se atenúan todos por igual.

## Acordes, tempo y tono (implementado)

- El worker analiza la canción al separarla: pulso con la batería; acordes con el instrumental sin
  batería ni voz, y el bajo para la fundamental. Se guarda en `harmony.json` y se sirve en
  `GET /v1/tracks/{id}/harmony`. Si falla, la separación no se ve afectada.
- Las canciones separadas antes de existir el análisis se completan solas cuando la cola está vacía.
- Velocidad: cada tramo se reproduce más rápido o lento y después se corrige el tono en un
  AudioWorklet. La batería va por un camino aparte que no se transpone. En valores originales, ese
  proceso queda fuera y el audio no se altera.
- El metrónomo se programa en el reloj de audio, compensando la latencia, y no pasa por el máster.
- Las correcciones del usuario se guardan en el navegador. La exportación usa el tono y la
  velocidad originales.

## Reconocimiento de instrumentos (implementado)

- Al subir una canción, el worker separa cuatro fragmentos de 5,3 s con HTDemucs y busca ahí los
  instrumentos: voz, batería y bajo por el volumen de su pista; los demás, con YAMNet sobre el
  acompañamiento. En la mezcla sin separar, YAMNet apenas distingue instrumentos.
- Una separación pedida mientras tanto tiene prioridad. Al terminarla, la lista se afina con la
  canción entera.
- Medido con canciones sintetizadas: acierta cuando el instrumento destaca en el acompañamiento y se
  le escapan los que suenan debajo de otros (un acordeón bajo un saxofón y una guitarra). No distingue
  la percusión latina de una batería. No se ha medido con grabaciones comerciales.
- `Track.instruments` es nulo mientras falta y una lista vacía si nada se reconoce con claridad.
- La interfaz marca los que son una pista posible y avisa de los demás, que van en «Resto».

## Exportación (implementada)

`POST /v1/tracks/{id}/exports/mix` o `/zip` devuelve un enlace firmado que dura 5 minutos. El
navegador lo abre como descarga normal y la API genera el archivo en streaming.

- La mezcla usa las mismas ganancias y la misma ley de panorama que Web Audio. Si va a saturar, se
  baja entera hasta −0,1 dB y se avisa. Para saberlo, se recorre una vez al pedir el enlace.
- El ZIP lleva las pistas sin ajustes y sin comprimir.

## Decisiones

**Servicio GPU con Cloud Tasks en vez de Cloud Run Jobs.** Cada ejecución de un Job arranca un
contenedor y carga el modelo. Un servicio con concurrencia 1 lo reutiliza entre canciones seguidas
y baja a cero al quedar inactivo. Cloud Tasks aporta reintentos y límite de ritmo. `max-instances`
acota el gasto. Se confirmará midiendo en la Fase 5.

**Motor intercambiable.** El worker es un paquete aparte: PyTorch no entra en la API. Un motor
implementa `Engine` y declara los nombres de sus stems. La consola crea un canal por cada uno.

**Reproductor de stems.** Descarga tramos de 4 segundos por rangos HTTP y los programa contra el
reloj de Web Audio: sin deriva y con memoria constante. Consume unos 8,5 Mbit/s. Para la nube
conviene escuchar una versión comprimida y reservar el WAV para exportar.

**Mezcla.** Niveles, panorama, solo y mute se guardan en el navegador. Pasarán a la cuenta en la
Fase 5.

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
- **Almacenamiento:** cuatro stems WAV de 4 minutos de 24 bits ocupan unos 250 MB. Conviene caducidad o guardar
  FLAC y convertir al exportar.

Antes de desplegar: alerta de presupuesto, `max-instances` bajo y cuota por usuario.

## Riesgos

1. **Licencia de los pesos.** El más importante; ver [modelos y licencias](MODELOS-Y-LICENCIAS.md).
2. **Derechos de los usuarios sobre lo que suben.** Hacen falta términos de uso y un procedimiento
   de retirada antes de abrir al público. Requiere asesoría legal.
3. **Cuota de GPU.** Google puede exigir solicitarla y tardar en concederla.
4. **Arranque en frío** del worker: se mitiga incluyendo los pesos en la imagen.
