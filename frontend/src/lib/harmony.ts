import { useCallback, useEffect, useState } from "react";
import type { Chord, Harmony, Key } from "./api";

export type Notation = "latin" | "english";

/** Ajustes de una canción. */
export interface Practice {
  semitones: number;
  speed: number;
  /** Correcciones del pulso detectado. */
  beatFactor: 0.5 | 1 | 2;
  meter: number | null;
  shift: number;
}

/** Ajustes comunes a todas las canciones. */
export interface Preferences {
  metronome: boolean;
  volume: number;
  countIn: boolean;
  notation: Notation;
}

/** Pulsos con las correcciones aplicadas. */
export interface Grid {
  beats: number[];
  meter: number;
  /** Índice del primer pulso que abre compás. */
  first: number;
  /** Segundos entre pulsos. */
  interval: number;
}

export interface TimedChord extends Pick<Chord, "root" | "quality"> {
  /** Segundos. */
  start: number;
  end: number;
}

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 1.5;
export const MAX_SEMITONES = 12;
export const METERS = [2, 3, 4, 6];

const mod = (value: number, size: number) => ((value % size) + size) % size;

/** Media de varios pulsos: uno solo varía unos milisegundos y movería el tempo. */
function beatInterval(beats: number[]): number {
  const span = Math.min(8, beats.length - 1);
  const spans = beats.slice(span).map((beat, i) => (beat - beats[i]!) / span);
  return spans.sort((a, b) => a - b)[Math.floor(spans.length / 2)] ?? 0.5;
}

export function buildGrid(harmony: Harmony, practice: Practice): Grid {
  let { beats, downbeat: first } = harmony;
  if (practice.beatFactor === 2) {
    beats = beats.flatMap((beat, i) => {
      const next = beats[i + 1];
      return next === undefined ? [beat] : [beat, (beat + next) / 2];
    });
    first *= 2;
  } else if (practice.beatFactor === 0.5) {
    const parity = first % 2;
    beats = beats.filter((_, i) => i % 2 === parity);
    first = (first - parity) / 2;
  }
  const meter = practice.meter ?? harmony.meter;
  return { beats, meter, first: mod(first + practice.shift, meter), interval: beatInterval(beats) };
}

export const bpmOf = (grid: Grid) => 60 / grid.interval;

export function timeChords(harmony: Harmony, duration: number): TimedChord[] {
  return harmony.chords.map(({ start, end, root, quality }) => ({
    root,
    quality,
    start: harmony.beats[start]!,
    end: harmony.beats[end] ?? duration,
  }));
}

/** Posición en pulsos, con decimales, de un instante. Fuera de la rejilla, extrapola. */
export function beatPosition({ beats, interval }: Grid, seconds: number): number {
  let low = 0;
  let high = beats.length - 1;
  if (seconds < beats[0]!) return (seconds - beats[0]!) / interval;
  if (seconds >= beats[high]!) return high + (seconds - beats[high]!) / interval;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (beats[middle]! <= seconds) low = middle;
    else high = middle;
  }
  return low + (seconds - beats[low]!) / (beats[high]! - beats[low]!);
}

// --- Nombres ---

const LETTERS = {
  english: ["C", "D", "E", "F", "G", "A", "B"],
  latin: ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"],
};
const SHARPS = [[0], [0, 1], [1], [1, 1], [2], [3], [3, 1], [4], [4, 1], [5], [5, 1], [6]];
const FLATS = [[0], [1, -1], [1], [2, -1], [2], [3], [4, -1], [4], [5, -1], [5], [6, -1], [6]];
/** Tonalidades mayores que se escriben con bemoles: Fa, Si♭, Mi♭, La♭ y Re♭. */
const FLAT_KEYS = [5, 10, 3, 8, 1];
const SUFFIX = { maj: "", min: "m", "7": "7", min7: "m7" };
const INTERVALS = { maj: [0, 4, 7], min: [0, 3, 7], "7": [0, 4, 7, 10], min7: [0, 3, 7, 10] };

/** Escribe notas y acordes ya transpuestos, con sostenidos o bemoles según la tonalidad. */
export function speller(key: Key, semitones: number, notation: Notation) {
  const tonic = mod(key.tonic + semitones, 12);
  const flats = FLAT_KEYS.includes(key.mode === "major" ? tonic : mod(tonic + 3, 12));
  const note = (pitch: number) => {
    const [letter, accidental] = (flats ? FLATS : SHARPS)[mod(pitch + semitones, 12)]!;
    const sign = accidental === 1 ? "♯" : accidental === -1 ? "♭" : "";
    return LETTERS[notation][letter!]! + sign;
  };
  return {
    key: `${note(key.tonic)} ${key.mode === "major" ? "mayor" : "menor"}`,
    chord: ({ root, quality }: Pick<Chord, "root" | "quality">) => note(root) + SUFFIX[quality],
    notes: ({ root, quality }: Pick<Chord, "root" | "quality">) =>
      INTERVALS[quality].map((interval) => note(root + interval)),
  };
}

// --- Persistencia en este navegador ---

const DEFAULT_PRACTICE: Practice = {
  semitones: 0,
  speed: 1,
  beatFactor: 1,
  meter: null,
  shift: 0,
};
const DEFAULT_PREFERENCES: Preferences = {
  metronome: false,
  volume: 0.7,
  countIn: false,
  notation: "latin",
};

function read<T extends object>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return fallback; // Dato dañado.
  }
}

function useStored<T extends object>(key: string, fallback: T) {
  const [value, setValue] = useState(() => read(key, fallback));
  useEffect(() => localStorage.setItem(key, JSON.stringify(value)), [key, value]);
  const change = useCallback(
    (changes: Partial<T>) => setValue((current) => ({ ...current, ...changes })),
    [],
  );
  return [value, change] as const;
}

const practiceKey = (trackId: string) => `stemlab.practice.${trackId}`;
export const forgetPractice = (trackId: string) => localStorage.removeItem(practiceKey(trackId));
export const usePractice = (trackId: string) => useStored(practiceKey(trackId), DEFAULT_PRACTICE);
export const usePreferences = () => useStored("stemlab.preferences", DEFAULT_PREFERENCES);
