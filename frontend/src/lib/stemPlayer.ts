import { getStems, type Stem } from "./api";
import { dbToGain, isAudible, type Mix } from "./mixer";
import { Player } from "./player";
import { orderStems } from "./stems";
import { decodeFrames, FRAME_BYTES, HEADER_BYTES, readHeader } from "./wav";

const CHUNK_SECONDS = 4;
const SCHEDULE_AHEAD = 8;
const START_DELAY = 0.06;
const FADE = 0.006;

interface Strip {
  input: GainNode;
  pan: StereoPannerNode;
  meter: [AnalyserNode, AnalyserNode];
}

/**
 * Reproduce los stems sincronizados a nivel de muestra.
 *
 * Descarga tramos cortos de cada WAV y los programa todos contra el mismo reloj de Web
 * Audio. Así no hay deriva entre pistas y la memoria no depende de la duración: decodificar
 * cuatro canciones enteras ocuparía más de 1 GB en una de 15 minutos.
 */
export class StemPlayer extends Player {
  stems: Stem[] = [];
  /** Esperando datos de la red. */
  buffering = false;
  playing = false;

  private context: AudioContext | null = null;
  private gate!: GainNode;
  private master!: GainNode;
  private masterMeter!: [AnalyserNode, AnalyserNode];
  private strips = new Map<string, Strip>();
  private mix: Mix | null = null;

  private rate = 44100;
  private frames = 0;
  private ready: AudioBuffer[][] = [];
  private pending = new Map<number, AbortController>();
  private sources = new Set<AudioBufferSourceNode>();

  /** Posición mientras el reloj no corre. */
  private offset: number;
  private anchorTime = 0;
  private anchorPosition = 0;
  private running = false;
  private nextChunk = 0;
  private timer = 0;
  private seekTimer = 0;
  private refreshing: Promise<void> | null = null;
  private disposed = false;

  constructor(
    readonly trackId: string,
    startAt = 0,
  ) {
    super();
    this.offset = startAt;
    void this.load();
  }

  get duration() {
    return this.frames / this.rate;
  }

  get position() {
    if (!this.running || !this.context) return this.offset;
    const elapsed = Math.max(0, this.context.currentTime - this.anchorTime);
    return Math.min(this.duration, this.anchorPosition + elapsed);
  }

  private async load() {
    this.error = null;
    try {
      const stems = orderStems(await getStems(this.trackId));
      const first = stems[0];
      if (!first) throw new Error("La canción no tiene stems.");
      const response = await fetch(first.playback.url, {
        headers: { Range: `bytes=0-${HEADER_BYTES - 1}` },
      });
      if (response.status !== 206) throw new Error("No se pudieron cargar los stems.");
      const header = readHeader(await response.arrayBuffer());
      if (this.disposed) return;
      this.rate = header.sampleRate;
      this.frames = header.frames;
      this.stems = stems;
      this.offset = Math.min(this.offset, this.duration);
      this.buildGraph();
      this.notify();
      if (this.playing) this.begin();
      else this.fetchChunk(this.chunkAt(this.offset));
    } catch (reason) {
      if (this.disposed) return;
      this.playing = false;
      this.buffering = false;
      this.failWith(reason);
    }
  }

  // --- Grafo: fader → panorama → medidor → máster → salida ---

  private buildGraph() {
    // Misma frecuencia que los archivos: si el navegador remuestreara cada tramo por
    // separado, se oirían los empalmes.
    const context = new AudioContext({ sampleRate: this.rate });
    this.context = context;
    this.gate = context.createGain();
    this.master = context.createGain();
    this.gate.connect(this.master).connect(context.destination);
    this.masterMeter = this.createMeter(this.master);
    for (const { name } of this.stems) {
      const input = context.createGain();
      const pan = context.createStereoPanner();
      input.connect(pan).connect(this.gate);
      this.strips.set(name, { input, pan, meter: this.createMeter(pan) });
    }
    if (this.mix) this.setMix(this.mix, true);
  }

  private createMeter(source: AudioNode): [AnalyserNode, AnalyserNode] {
    const splitter = this.context!.createChannelSplitter(2);
    source.connect(splitter);
    const side = (channel: number) => {
      const analyser = this.context!.createAnalyser();
      analyser.fftSize = 2048;
      splitter.connect(analyser, channel);
      return analyser;
    };
    return [side(0), side(1)];
  }

  setMix(mix: Mix, immediate = false) {
    this.mix = mix;
    if (!this.context) return;
    const set = (param: AudioParam, value: number) => {
      if (immediate) param.value = value;
      else param.setTargetAtTime(value, this.context!.currentTime, 0.012);
    };
    set(this.master.gain, dbToGain(mix.master));
    for (const [name, strip] of this.strips) {
      const channel = mix.channels[name];
      if (!channel) continue;
      set(strip.input.gain, isAudible(mix, name) ? dbToGain(channel.db) : 0);
      set(strip.pan.pan, channel.pan);
    }
  }

  /** Pico reciente [izquierda, derecha] de un canal, o del máster si no se indica. */
  levels(name?: string): [number, number] {
    const meter = name ? this.strips.get(name)?.meter : this.masterMeter;
    if (!meter || !this.running) return [0, 0];
    return meter.map((analyser) => {
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (const value of data) peak = Math.max(peak, Math.abs(value));
      return peak;
    }) as [number, number];
  }

  // --- Transporte ---

  play() {
    if (this.playing) return;
    this.playing = true;
    if (this.error || !this.context) {
      this.buffering = true;
      if (this.error && !this.context) void this.load();
      else if (this.context) this.begin();
    } else this.begin();
    this.error = null;
    this.notify();
  }

  pause() {
    this.playing = false;
    this.halt();
    this.notify();
  }

  seek(seconds: number) {
    if (!this.context) return;
    const target = Math.min(Math.max(0, seconds), this.duration);
    this.halt();
    this.offset = target;
    // Al arrastrar llegan muchas posiciones: solo se descarga la última.
    window.clearTimeout(this.seekTimer);
    this.seekTimer = window.setTimeout(() => {
      if (this.disposed || this.running) return;
      if (this.playing) this.begin();
      else this.fetchChunk(this.chunkAt(this.offset));
    }, 60);
    this.notify();
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    window.clearTimeout(this.seekTimer);
    this.halt();
    for (const controller of this.pending.values()) controller.abort();
    void this.context?.close();
  }

  /** Espera a tener el primer tramo; `pump` arranca el reloj cuando llega. */
  private begin() {
    if (this.offset >= this.duration) this.offset = 0;
    this.nextChunk = this.chunkAt(this.offset);
    this.buffering = true;
    void this.context!.resume();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.pump(), 100);
    this.pump();
  }

  /** Detiene el reloj con un fundido mínimo para que no suene un chasquido. */
  private halt() {
    this.offset = this.position;
    this.running = false;
    this.buffering = false;
    window.clearInterval(this.timer);
    if (!this.context) return;
    const now = this.context.currentTime;
    this.gate.gain.cancelScheduledValues(now);
    this.gate.gain.setTargetAtTime(0, now, FADE);
    for (const source of this.sources) source.stop(now + FADE * 5);
    this.sources.clear();
  }

  private chunkAt(seconds: number) {
    return Math.min(this.chunkCount - 1, Math.floor(seconds / CHUNK_SECONDS));
  }
  private get chunkCount() {
    return Math.max(1, Math.ceil(this.frames / (CHUNK_SECONDS * this.rate)));
  }

  private pump() {
    const context = this.context;
    if (!context || !this.playing) return;
    const now = context.currentTime;

    if (!this.running) {
      if (this.ready[this.nextChunk]) {
        this.anchorTime = now + START_DELAY;
        this.anchorPosition = this.offset;
        this.running = true;
        this.buffering = false;
        this.gate.gain.cancelScheduledValues(now);
        this.gate.gain.setValueAtTime(0, this.anchorTime);
        this.gate.gain.setTargetAtTime(1, this.anchorTime, FADE / 2);
        this.notify();
      }
    } else if (this.position >= this.duration) {
      this.playing = false;
      this.halt();
      this.offset = 0;
      this.notify();
      return;
    }

    while (this.running && this.nextChunk < this.chunkCount) {
      const start = this.nextChunk * CHUNK_SECONDS;
      const when = this.anchorTime + start - this.anchorPosition;
      if (when > now + SCHEDULE_AHEAD) break;
      const buffers = this.ready[this.nextChunk];
      if (!buffers) {
        // La red no llegó a tiempo: se para en el empalme y sigue cuando haya datos.
        if (when <= now + 0.02) {
          this.halt();
          this.offset = start;
          this.buffering = true;
          this.timer = window.setInterval(() => this.pump(), 100);
          this.notify();
        }
        break;
      }
      buffers.forEach((buffer, index) => {
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.strips.get(this.stems[index]!.name)!.input);
        source.start(Math.max(when, this.anchorTime), Math.max(0, this.anchorPosition - start));
        source.onended = () => this.sources.delete(source);
        this.sources.add(source);
      });
      this.nextChunk++;
    }

    const current = this.chunkAt(this.position);
    for (let i = current; i <= current + 3; i++) this.fetchChunk(i);
    this.ready.forEach((_, i) => {
      if (i < current - 1 || i > current + 4) delete this.ready[i];
    });
    for (const [i, controller] of this.pending)
      if (i < current || i > current + 4) controller.abort();
  }

  // --- Descarga ---

  private fetchChunk(index: number) {
    if (index >= this.chunkCount || this.ready[index] || this.pending.has(index)) return;
    const controller = new AbortController();
    this.pending.set(index, controller);
    const first = index * CHUNK_SECONDS * this.rate;
    const last = Math.min(this.frames, first + CHUNK_SECONDS * this.rate);
    const range = `bytes=${HEADER_BYTES + first * FRAME_BYTES}-${HEADER_BYTES + last * FRAME_BYTES - 1}`;
    Promise.all(this.stems.map((_, stem) => this.fetchRange(stem, range, controller.signal)))
      .then((parts) => {
        this.pending.delete(index);
        if (this.disposed) return;
        this.ready[index] = parts.map((data) => {
          const [left, right] = decodeFrames(data);
          const buffer = this.context!.createBuffer(2, left.length, this.rate);
          buffer.copyToChannel(left, 0);
          buffer.copyToChannel(right, 1);
          return buffer;
        });
        this.pump();
      })
      .catch(() => {
        this.pending.delete(index);
        if (this.disposed || controller.signal.aborted) return;
        controller.abort();
        this.playing = false;
        this.halt();
        this.failWith("Se interrumpió la carga del audio. Pulsa reproducir para continuar.");
      });
  }

  private async fetchRange(stem: number, range: string, signal: AbortSignal) {
    const get = () => fetch(this.stems[stem]!.playback.url, { headers: { Range: range }, signal });
    let response = await get();
    if (response.status === 403) {
      // URL temporal caducada. Todas caducan a la vez: basta una renovación.
      this.refreshing ??= getStems(this.trackId)
        .then((stems) => {
          this.stems = orderStems(stems);
        })
        .finally(() => {
          this.refreshing = null;
        });
      await this.refreshing;
      response = await get();
    }
    if (response.status !== 206) throw new Error(`Respuesta ${response.status}`);
    return response.arrayBuffer();
  }
}
