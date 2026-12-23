export interface Track {
  id: string;
  title: string;
  size_bytes: number;
  status: "uploading" | "analyzing" | "ready";
  created_at: string;
  audio: {
    format: string;
    codec: string;
    duration_seconds: number;
    sample_rate: number;
    channels: number;
  } | null;
  separation: Separation | null;
  /** Vacío mientras no se han analizado los acordes. */
  harmony: "ready" | "failed" | null;
  /** Instrumentos reconocidos. Vacío mientras no se han buscado. */
  instruments: string[] | null;
  /** Avance de 0 a 1 mientras se buscan; vacío si espera su turno. */
  listening: number | null;
}

export interface Key {
  /** 0 es Do. */
  tonic: number;
  mode: "major" | "minor";
}

export interface Chord {
  /** Índices de `beats`; `end` no se incluye. */
  start: number;
  end: number;
  root: number;
  quality: "maj" | "min" | "7" | "min7";
}

export interface Harmony {
  /** Segundos. */
  beats: number[];
  meter: number;
  downbeat: number;
  key: Key;
  chords: Chord[];
}

export interface Separation {
  status: "queued" | "processing" | "succeeded" | "failed";
  progress: number;
  /** Las pistas pedidas, sin contar el resto. */
  requested: string[];
  stems: string[];
  error: string | null;
}

export interface Stem {
  name: string;
  playback: { url: string };
  download: { url: string };
  waveform: WaveformData;
}

export interface WaveformData {
  peak: number[];
  rms: number[];
}

export interface Limits {
  extensions: string[];
  max_upload_bytes: number;
  max_duration_seconds: number;
}

interface SignedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
}

export class ApiError extends Error {
  /** `retryable` es falso cuando repetir la misma petición daría el mismo resultado. */
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
  }
}

const BASE = import.meta.env.VITE_API_URL ?? "";
const OFFLINE = "No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.";

/** El almacenamiento local firma rutas relativas; el de la nube, URLs completas. */
const resolve = (url: string) => (url.startsWith("/") ? BASE + url : url);

function errorFrom(status: number, body: string): ApiError {
  try {
    const message = JSON.parse(body)?.error?.message;
    if (typeof message === "string") return new ApiError(message, status !== 413 && status !== 422);
  } catch {
    // La respuesta no viene de la API (un proxy, por ejemplo).
  }
  return new ApiError(status >= 500 ? OFFLINE : `El servidor rechazó la petición (${status}).`);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(BASE + path, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new ApiError(OFFLINE);
  }
  if (!response.ok) throw errorFrom(response.status, await response.text());
  return response.status === 204 ? (undefined as T) : response.json();
}

export const getLimits = () => request<Limits>("/v1/limits");
export const listTracks = () => request<Track[]>("/v1/tracks");
export const getWaveform = (id: string) => request<WaveformData>(`/v1/tracks/${id}/waveform`);
export const getHarmony = (id: string) => request<Harmony>(`/v1/tracks/${id}/harmony`);
export const deleteTrack = (id: string) =>
  request<void>(`/v1/tracks/${id}`, { method: "DELETE" });

export async function getStems(id: string): Promise<Stem[]> {
  const stems = await request<Stem[]>(`/v1/tracks/${id}/stems`);
  return stems.map((stem) => ({
    ...stem,
    playback: { url: resolve(stem.playback.url) },
    download: { url: resolve(stem.download.url) },
  }));
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

export const separateTrack = (id: string, stems: string[]) =>
  post<Track>(`/v1/tracks/${id}/separate`, { stems });

export interface MixSettings {
  channels: Record<string, { gain: number; pan: number }>;
  master: number;
}

export async function requestArchive(id: string): Promise<string> {
  return resolve((await post<SignedRequest>(`/v1/tracks/${id}/exports/zip`)).url);
}

export async function requestMix(id: string, mix: MixSettings) {
  const result = await post<{ download: SignedRequest; attenuation_db: number }>(
    `/v1/tracks/${id}/exports/mix`,
    mix,
  );
  return { url: resolve(result.download.url), attenuationDb: result.attenuation_db };
}

export async function getPlaybackUrl(id: string): Promise<string> {
  return resolve((await request<SignedRequest>(`/v1/tracks/${id}/playback`)).url);
}

/** Pide una URL firmada, sube el archivo directamente y confirma para que se valide. */
export async function uploadTrack(
  file: File,
  signal: AbortSignal,
  onProgress: (sent: number) => void,
): Promise<Track> {
  const { track, upload } = await request<{ track: Track; upload: SignedRequest }>("/v1/tracks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, size_bytes: file.size }),
    signal,
  });
  try {
    await send(upload, file, signal, onProgress);
    return await request<Track>(`/v1/tracks/${track.id}/complete`, { method: "POST", signal });
  } catch (error) {
    // Libera lo ya subido. Si también falla, el servidor purga las cargas abandonadas.
    deleteTrack(track.id).catch(() => {});
    throw error;
  }
}

/** XMLHttpRequest porque fetch no informa del progreso de subida. */
function send(
  upload: SignedRequest,
  file: File,
  signal: AbortSignal,
  onProgress: (sent: number) => void,
): Promise<void> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(new ApiError("Carga cancelada."));
    const xhr = new XMLHttpRequest();
    xhr.open(upload.method, resolve(upload.url));
    for (const [name, value] of Object.entries(upload.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () =>
      xhr.status < 300 ? done() : fail(errorFrom(xhr.status, xhr.responseText));
    xhr.onerror = () => fail(new ApiError("Se interrumpió la carga. Inténtalo de nuevo."));
    xhr.onabort = () => fail(new ApiError("Carga cancelada."));
    signal.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}
