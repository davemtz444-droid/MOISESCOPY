import type { Track } from "./api";

export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function formatSize(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  return `${mb.toLocaleString("es", { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

export function describeAudio(audio: NonNullable<Track["audio"]>): string {
  const rate = (audio.sample_rate / 1000).toLocaleString("es", { maximumFractionDigits: 1 });
  return `${audio.format}, ${rate} kHz, ${audio.channels === 1 ? "mono" : "estéreo"}`;
}

/** Marcas de tiempo redondas, sin que las etiquetas se pisen. */
export function rulerTicks(duration: number, width: number, minGap = 72): number[] {
  if (duration <= 0 || width <= 0) return [];
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find((s) => (s / duration) * width >= minGap) ?? 600;
  const ticks: number[] = [];
  // La última marca se omite si su etiqueta quedaría cortada por el borde.
  for (let t = 0; t === 0 || (t / duration) * width <= width - 36; t += step) ticks.push(t);
  return ticks;
}

/** Reduce los valores a un número de columnas conservando el máximo de cada tramo. */
export function resampleMax(values: number[], columns: number): number[] {
  return Array.from({ length: columns }, (_, i) => {
    const start = Math.floor((i * values.length) / columns);
    const end = Math.max(start + 1, Math.floor(((i + 1) * values.length) / columns));
    let max = 0;
    for (let j = start; j < end; j++) max = Math.max(max, values[j] ?? 0);
    return max;
  });
}

export function checkFile(
  file: { name: string; size: number },
  limits: { extensions: string[]; max_upload_bytes: number },
): string | null {
  const name = file.name.toLowerCase();
  if (!limits.extensions.some((extension) => name.endsWith(extension)))
    return "Formato no admitido. Usa un archivo WAV, MP3 o FLAC.";
  if (file.size > limits.max_upload_bytes)
    return `Pesa ${formatSize(file.size)} y el máximo es ${formatSize(limits.max_upload_bytes)}.`;
  if (file.size === 0) return "El archivo está vacío.";
  return null;
}
