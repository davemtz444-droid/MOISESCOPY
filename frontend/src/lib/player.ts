import { getPlaybackUrl, getWaveform, type WaveformData } from "./api";

/** Lo que la interfaz necesita de un reproductor, sea del original o de los stems. */
export abstract class Player {
  abstract readonly position: number;
  abstract readonly playing: boolean;
  error: string | null = null;

  /** Cambia con cada aviso: es la instantánea que lee React. */
  version = 0;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  protected notify() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  protected failWith(reason: unknown) {
    this.error = reason instanceof Error ? reason.message : String(reason);
    this.notify();
  }

  abstract play(): void;
  abstract pause(): void;
  abstract seek(seconds: number): void;
  abstract dispose(): void;

  toggle = () => (this.playing ? this.pause() : this.play());
}

const VOLUME_KEY = "stemlab.volume";

/** La canción sin separar: un elemento <audio> normal. */
export class OriginalPlayer extends Player {
  waveform: WaveformData | null = null;
  private audio = new Audio();
  private renewed = false;
  private wanted = false;
  private disposed = false;

  constructor(readonly trackId: string) {
    super();
    const saved = Number.parseFloat(localStorage.getItem(VOLUME_KEY) ?? "");
    this.audio.volume = saved >= 0 && saved <= 1 ? saved : 1;
    for (const name of ["play", "pause", "seeked", "loadedmetadata"])
      this.audio.addEventListener(name, () => this.notify());
    this.audio.addEventListener("playing", () => {
      this.renewed = false;
    });
    this.audio.addEventListener("ended", () => {
      this.wanted = false;
      this.notify();
    });
    this.audio.addEventListener("error", () => void this.recover());
    void this.load();
  }

  get position() {
    return this.audio.currentTime;
  }
  get playing() {
    return this.wanted;
  }
  get volume() {
    return this.audio.volume;
  }
  set volume(value: number) {
    this.audio.volume = value;
    localStorage.setItem(VOLUME_KEY, String(value));
    this.notify();
  }

  private async load(position = 0) {
    this.error = null;
    try {
      const [url, waveform] = await Promise.all([
        getPlaybackUrl(this.trackId),
        this.waveform ?? getWaveform(this.trackId),
      ]);
      if (this.disposed) return;
      this.waveform = waveform;
      this.audio.src = url;
      this.audio.currentTime = position;
      if (this.wanted) this.start();
      this.notify();
    } catch (reason) {
      this.wanted = false;
      this.failWith(reason);
    }
  }

  private async recover() {
    if (this.disposed) return;
    if (this.renewed) {
      this.wanted = false;
      return this.failWith("No se pudo reproducir la canción en este navegador.");
    }
    // Lo habitual es que la URL temporal haya caducado: pide otra y continúa donde iba.
    this.renewed = true;
    await this.load(this.audio.currentTime);
  }

  private start() {
    this.audio.play().catch((reason: DOMException) => {
      if (reason.name !== "NotAllowedError") return;
      this.wanted = false;
      this.failWith("Pulsa reproducir para iniciar el audio.");
    });
  }

  play() {
    this.wanted = true;
    if (this.error) {
      this.renewed = false;
      void this.load(this.audio.currentTime);
    } else if (this.audio.src) this.start();
    this.notify();
  }
  pause() {
    this.wanted = false;
    this.audio.pause();
    this.notify();
  }
  seek(seconds: number) {
    if (Number.isFinite(this.audio.duration))
      this.audio.currentTime = Math.min(Math.max(0, seconds), this.audio.duration);
  }
  dispose() {
    this.disposed = true;
    this.audio.pause();
    this.audio.removeAttribute("src");
  }
}
