# Modelos y licencias

Revisado en diciembre de 2026. No es asesoría legal.

La licencia del **código** de un modelo no cubre sus **pesos** entrenados.

| Modelo | Código | Pesos | ¿Uso comercial? |
|---|---|---|---|
| HTDemucs, 4 stems | MIT | Sin licencia clara | Sin resolver |
| HTDemucs 6s, añade guitarra y piano | MIT | Probablemente CC BY-NC, según su autor | No |
| Open-Unmix `umxl` | MIT | CC BY-NC-SA 4.0 | No |
| BS-RoFormer y Mel-RoFormer | MIT | Varía; varios CC BY-NC-SA | Caso por caso |
| Spleeter, 4 stems | MIT | El README solo menciona el código | Sin confirmar; menor calidad |

El [README de Demucs](https://github.com/adefossez/demucs#license) lo dice expresamente: «The license
of the weights is not clear», porque el entrenamiento usó MUSDB18, que
[excluye el uso comercial](https://zenodo.org/records/3338373) sin permiso de los titulares.

## Plan

La app usa HTDemucs, y HTDemucs 6s solo cuando se pide guitarra o teclado. Según sus autores, la
guitarra es aceptable y el piano «not working great».

HTDemucs sirve para desarrollar y evaluar (Fase 2). **Antes de cobrar o abrir al público** hay que
elegir una salida:

1. Obtener opinión legal o permiso sobre los pesos.
2. Contratar un motor con licencia comercial (Music.AI, AudioShake o LALAL.AI). Es de pago y no
   publican todos sus precios.
3. Entrenar pesos propios con música licenciada. Es lo más caro y lo más sólido.

El motor intercambiable permite cualquiera de las tres sin rehacer el producto.

## Dependencias actuales

- **npm:** MIT, ISC, BSD-3-Clause, 0BSD, Apache-2.0, BlueOak-1.0.0 y MPL-2.0 (herramientas de
  compilación). Tipografía Archivo: OFL-1.1.
- **Python:** MIT, BSD, Apache-2.0, PSF-2.0 y MPL-2.0 (`certifi`, solo en pruebas).
- **FFmpeg:** LGPL o GPL según la compilación. Se ejecuta como programa aparte. Si se distribuye en
  una imagen, hay que cumplir la licencia de esa compilación.

## Acordes, tempo y tono

| Pieza | Uso | Licencia |
|---|---|---|
| librosa | Pulso y espectro para leer acordes | ISC |
| soxr (la usa librosa) | Remuestreo | LGPL 2.1, como biblioteca aparte |
| Signalsmith Stretch | Velocidad y tono en el navegador | MIT |

La lectura de acordes, compás y tonalidad es código propio (`worker/src/stemlab_worker/harmony.py`),
sin modelos entrenados: no hereda restricciones de datos. Reconoce acordes mayores, menores y de
séptima. En seis canciones sintetizadas con instrumentos sampleados y respuestas conocidas, ya
separadas con HTDemucs desde un MP3, acertó fundamental y modo en todas; la séptima exacta, entre el
78 y el 100 %. **No se ha medido con grabaciones comerciales**, donde el acierto será menor.

## Reconocimiento de instrumentos

| Pieza | Uso | Licencia |
|---|---|---|
| YAMNet (Google) | Reconoce instrumentos, no los separa | Código y pesos Apache 2.0, según [uno de sus autores](https://groups.google.com/g/audioset-users/c/Ly4guQnlv_o) |
| h5py | Lee sus pesos | BSD |

La red está reescrita en PyTorch (`worker/src/stemlab_worker/instruments.py`) y carga los pesos
publicados por Google. Frente a la misma red en TensorFlow, las puntuaciones difieren menos de 0,01.
