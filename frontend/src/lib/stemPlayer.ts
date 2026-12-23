import { getStems, type Stem } from "./api";
import type { Grid } from "./harmony";
import { dbToGain, isAudible, type Mix } from "./mixer";
import { Player } from "./player";
import { orderStems } from "./stems";
import { createStretch, type StretchNode } from "./stretch";
import { decodeFrames, FRAME_BYTES, HEADER_BYTES, readHeader } from "./wav";

const CHUNK_SECONDS = 4;
const SCHEDULE_AHEAD = 8;
const START_DELAY = 0.06;
const FADE = 0.006;
/** Antelación con la que se programan los clics. */
const CLICKS_AHEAD = 2;

export interface Playback {
  /** 1 es la velocidad original. */
  speed: number;
  semitones: number;
}

export interface Metronome {
  on: boolean;
  /** 0..1 */
  volume: number;
  /** Un compás de clics antes de empezar. */
  countIn: boolean;
}

interface Stretches {
  music: StretchNode;
  drums: StretchNode;
  /** A velocidad original la batería solo necesita esperar al resto. */
  wait: DelayNode;
  latency: number;
}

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
 *
 * Para cambiar la velocidad, los tramos se reproducen más rápido o más despacio, y después se
 * corrige el tono que eso altera. La batería va por otro camino: nunca se transpone.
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
  /** Comienzo, en el reloj, del primer tramo programado. */
  private origin = 0;
  private originChunk = 0;
  private running = false;
  private nextChunk = 0;
  private timer = 0;
  private seekTimer = 0;
  private refreshing: Promise<void> | null = null;
  private disposed = false;

  private music!: GainNode;
  private drums!: GainNode;
  private playback: Playback = { speed: 1, semitones: 0 };
  private wanted = this.playback;
  private stretches: Promise<Stretches> | null = null;
  /** Retraso de la salida respecto a lo programado. */
  private delay = 0;

  private grid: Grid | null = null;
  private metronome: Metronome = { on: false, volume: 0.7, countIn: false };
  private metronomeGain!: GainNode;
  private clickBuffers!: { strong: AudioBuffer; weak: AudioBuffer };
  private clicks = new Set<AudioBufferSourceNode>();
  private nextBeat = 0;
  private countPending = false;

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
    const elapsed = Math.max(0, this.context.currentTime - this.anchorTime - this.delay);
    return Math.min(this.duration, this.anchorPosition + elapsed * this.playback.speed);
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

  // --- Grafo: fader → panorama → medidor → velocidad y tono → máster → salida ---

  private buildGraph() {
    // Misma frecuencia que los archivos: si el navegador remuestreara cada tramo por
    // separado, se oirían los empalmes.
    const context = new AudioContext({ sampleRate: this.rate });
    this.context = context;
    this.gate = context.createGain();
    this.master = context.createGain();
    this.gate.connect(this.master).connect(context.destination);
    this.masterMeter = this.createMeter(this.master);
    this.music = context.createGain();
    this.drums = context.createGain();
    this.music.connect(this.gate);
    this.drums.connect(this.gate);
    // El clic no pasa por el máster: es una referencia, no parte de la mezcla.
    this.metronomeGain = context.createGain();
    this.metronomeGain.connect(context.destination);
    this.clickBuffers = { strong: this.createClick(1760), weak: this.createClick(1175) };
    this.setMetronome(this.metronome);
    for (const { name } of this.stems) {
      const input = context.createGain();
      const pan = context.createStereoPanner();
      input.connect(pan).connect(name === "drums" ? this.drums : this.music);
      this.strips.set(name, { input, pan, meter: this.createMeter(pan) });
    }
    if (this.mix) this.setMix(this.mix, true);
    if (this.wanted !== this.playback) void this.applyPlayback();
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

  // --- Velocidad y tono ---

  setPlayback(playback: Playback) {
    const { speed, semitones } = this.wanted;
    if (speed === playback.speed && semitones === playback.semitones) return;
    this.wanted = playback;
    if (this.context) void this.applyPlayback();
  }

  private async applyPlayback() {
    const target = this.wanted;
    const active = target.speed !== 1 || target.semitones !== 0;
    let nodes: Stretches | null = null;
    try {
      if (active || this.stretches) nodes = await (this.stretches ??= this.loadStretches());
    } catch {
      this.stretches = null;
      if (!this.disposed) this.failWith("Este navegador no puede cambiar la velocidad ni el tono.");
      return;
    }
    // Mientras cargaba pudo llegar otro ajuste, que se aplicará solo.
    if (this.disposed || target !== this.wanted) return;

    // Los tramos deben medir un número entero de muestras para que no se oigan los empalmes.
    const chunk = CHUNK_SECONDS * this.rate;
    const next = { ...target, speed: chunk / Math.round(chunk / target.speed) };
    const correction = -12 * Math.log2(next.speed);
    nodes?.music.schedule({ active: true, semitones: correction + next.semitones });
    nodes?.drums.schedule({ active: true, semitones: correction });

    const delay = active ? nodes!.latency : 0;
    if (next.speed === this.playback.speed && delay === this.delay) {
      this.playback = next; // Solo cambia el tono: no hace falta cortar el sonido.
      return;
    }
    const resume = this.running || this.buffering;
    this.halt();
    this.playback = next;
    this.delay = delay;
    // El fundido de `halt` termina antes de cambiar los cables.
    await new Promise((done) => setTimeout(done, FADE * 5000));
    if (this.disposed) return;
    this.music.disconnect();
    this.drums.disconnect();
    this.music.connect(active ? nodes!.music : this.gate);
    if (!active) this.drums.connect(this.gate);
    else this.drums.connect(next.speed === 1 ? nodes!.wait : nodes!.drums);
    if (resume && this.playing && !this.running) this.begin();
    this.notify();
  }

  private async loadStretches(): Promise<Stretches> {
    const context = this.context!;
    const [music, drums] = await Promise.all([createStretch(context), createStretch(context)]);
    const latency = await music.latency();
    const wait = context.createDelay(1);
    wait.delayTime.value = latency;
    for (const node of [music, drums, wait]) node.connect(this.gate);
    return { music, drums, wait, latency };
  }

  // --- Metrónomo ---

  setGrid(grid: Grid | null) {
    this.grid = grid;
    this.stopClicks();
    this.nextBeat = this.beatAfter(this.position);
  }

  setMetronome(metronome: Metronome) {
    this.metronome = metronome;
    if (!this.context) return;
    // Cuadrático: el oído percibe el volumen de forma aproximadamente logarítmica.
    const gain = metronome.on ? metronome.volume ** 2 : 0;
    this.metronomeGain.gain.setTargetAtTime(gain, this.context.currentTime, 0.01);
  }

  private createClick(hz: number): AudioBuffer {
    const buffer = this.context!.createBuffer(1, Math.round(this.rate * 0.05), this.rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const t = i / this.rate;
      data[i] = Math.sin(2 * Math.PI * hz * t) * Math.exp(-90 * t);
    }
    return buffer;
  }

  private beatAfter(seconds: number) {
    const index = this.grid?.beats.findIndex((beat) => beat >= seconds - 0.001) ?? -1;
    return index < 0 ? (this.grid?.beats.length ?? 0) : index;
  }

  /** Momento del reloj en que se oye un punto de la canción. */
  private heardAt(seconds: number) {
    return this.anchorTime + this.delay + (seconds - this.anchorPosition) / this.playback.speed;
  }

  private click(strong: boolean, when: number, output: AudioNode) {
    const source = this.context!.createBufferSource();
    source.buffer = strong ? this.clickBuffers.strong : this.clickBuffers.weak;
    source.connect(output);
    source.start(when);
    source.onended = () => this.clicks.delete(source);
    this.clicks.add(source);
  }

  private stopClicks() {
    for (const source of this.clicks) source.stop();
    this.clicks.clear();
  }

  /** Espera que añade la cuenta de entrada: termina justo en el siguiente pulso. */
  private countInLead(): { lead: number; interval: number; gap: number } | null {
    if (!this.countPending || !this.metronome.countIn || !this.grid) return null;
    const beat = this.grid.beats[this.beatAfter(this.offset)];
    if (beat === undefined) return null;
    const interval = this.grid.interval / this.playback.speed;
    const gap = (beat - this.offset) / this.playback.speed;
    return { lead: Math.max(0, this.grid.meter * interval - gap), interval, gap };
  }

  private scheduleClicks() {
    const { grid, context } = this;
    if (!grid || !context) return;
    for (; this.nextBeat < grid.beats.length; this.nextBeat++) {
      const when = this.heardAt(grid.beats[this.nextBeat]!);
      if (when > context.currentTime + CLICKS_AHEAD) break;
      if (when < context.currentTime) continue;
      const strong = (this.nextBeat - grid.first) % grid.meter === 0;
      this.click(strong, when, this.metronomeGain);
    }
  }

  // --- Transporte ---

  play() {
    if (this.playing) return;
    this.playing = true;
    this.countPending = true;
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
    this.stopClicks();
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
        const count = this.countInLead();
        this.countPending = false;
        const { speed } = this.playback;
        const into = (this.offset - this.nextChunk * CHUNK_SECONDS) / speed;
        // Todos los tramos empiezan en una muestra exacta del reloj.
        const start = now + START_DELAY + (count?.lead ?? 0);
        this.origin = Math.round((start - into) * this.rate) / this.rate;
        this.originChunk = this.nextChunk;
        this.anchorTime = this.origin + into;
        this.anchorPosition = this.offset;
        this.nextBeat = this.beatAfter(this.offset);
        if (count) {
          const target = this.anchorTime + this.delay + count.gap;
          for (let left = this.grid!.meter; left > 0; left--) {
            const when = target - left * count.interval;
            this.click(left === this.grid!.meter, when, context.destination);
          }
        }
        this.running = true;
        this.buffering = false;
        this.gate.gain.cancelScheduledValues(now);
        this.gate.gain.setValueAtTime(0, this.anchorTime + this.delay);
        this.gate.gain.setTargetAtTime(1, this.anchorTime + this.delay, FADE / 2);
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
      const length = Math.round((CHUNK_SECONDS * this.rate) / this.playback.speed) / this.rate;
      const when = this.origin + (this.nextChunk - this.originChunk) * length;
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
        source.playbackRate.value = this.playback.speed;
        source.connect(this.strips.get(this.stems[index]!.name)!.input);
        source.start(Math.max(when, this.anchorTime), Math.max(0, this.anchorPosition - start));
        source.onended = () => this.sources.delete(source);
        this.sources.add(source);
      });
      this.nextChunk++;
    }

    if (this.running) this.scheduleClicks();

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
