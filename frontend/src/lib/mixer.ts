import { useCallback, useEffect, useState } from "react";
import type { MixSettings } from "./api";

export interface Channel {
  db: number;
  /** -1 izquierda, 0 centro, 1 derecha. */
  pan: number;
  mute: boolean;
  solo: boolean;
}

export interface Mix {
  channels: Record<string, Channel>;
  master: number;
}

export const MAX_DB = 6;

/** Recorrido del fader: más resolución cerca de 0 dB, como en una mesa. */
const TAPER: readonly (readonly [position: number, db: number])[] = [
  [0, -72],
  [0.08, -50],
  [0.25, -30],
  [0.5, -12],
  [0.8, 0],
  [1, MAX_DB],
];

function interpolate(value: number, from: 0 | 1, to: 0 | 1): number {
  for (let i = 1; i < TAPER.length; i++) {
    const low = TAPER[i - 1]!;
    const high = TAPER[i]!;
    if (value <= high[from]) {
      const share = (value - low[from]) / (high[from] - low[from]);
      return low[to] + Math.max(0, share) * (high[to] - low[to]);
    }
  }
  return TAPER.at(-1)![to];
}

/** El tope inferior es silencio total. */
export const positionToDb = (position: number) =>
  position <= 0 ? Number.NEGATIVE_INFINITY : interpolate(position, 0, 1);
export const dbToPosition = (db: number) => (db === Number.NEGATIVE_INFINITY ? 0 : interpolate(db, 1, 0));
export const dbToGain = (db: number) => 10 ** (db / 20);

export function formatDb(db: number): string {
  if (db === Number.NEGATIVE_INFINITY) return "−∞";
  const value = Math.abs(db).toLocaleString("es", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return `${db > 0.04 ? "+" : db < -0.04 ? "−" : ""}${value}`;
}

/** Con algún solo activo, solo suenan esos canales. Mute siempre gana. */
export function isAudible(mix: Mix, name: string): boolean {
  const channel = mix.channels[name];
  if (!channel || channel.mute) return false;
  return channel.solo || !Object.values(mix.channels).some((c) => c.solo);
}

/** Lo que suena ahora mismo, en ganancias lineales, para exportarlo igual. */
export function exportSettings(mix: Mix): MixSettings {
  const audible = Object.entries(mix.channels).filter(([name]) => isAudible(mix, name));
  return {
    channels: Object.fromEntries(
      audible.map(([name, { db, pan }]) => [name, { gain: dbToGain(db), pan }]),
    ),
    master: dbToGain(mix.master),
  };
}

const NEUTRAL: Channel = { db: 0, pan: 0, mute: false, solo: false };

export const neutralMix = (names: string[]): Mix => ({
  channels: Object.fromEntries(names.map((name) => [name, { ...NEUTRAL }])),
  master: 0,
});

const storageKey = (trackId: string) => `stemlab.mix.${trackId}`;

export const forgetMix = (trackId: string) => localStorage.removeItem(storageKey(trackId));

function restore(trackId: string, names: string[]): Mix {
  const mix = neutralMix(names);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(trackId)) ?? "{}");
    // JSON guarda -Infinity como null.
    const db = (value: unknown) =>
      value === null ? Number.NEGATIVE_INFINITY : typeof value === "number" ? value : 0;
    if ("master" in saved) mix.master = db(saved.master);
    for (const name of names) {
      const channel = saved.channels?.[name];
      if (channel) mix.channels[name] = { ...NEUTRAL, ...channel, db: db(channel.db) };
    }
  } catch {
    // Datos dañados: se empieza con la mezcla neutra.
  }
  return mix;
}

/** Mezcla de una canción, guardada en este navegador. */
export function useMix(trackId: string, names: string[]) {
  const [mix, setMix] = useState(() => restore(trackId, names));

  useEffect(() => {
    localStorage.setItem(storageKey(trackId), JSON.stringify(mix));
  }, [trackId, mix]);

  const setChannel = useCallback((name: string, changes: Partial<Channel>) => {
    setMix((current) => ({
      ...current,
      channels: { ...current.channels, [name]: { ...current.channels[name]!, ...changes } },
    }));
  }, []);
  const setMaster = useCallback((master: number) => setMix((m) => ({ ...m, master })), []);
  const reset = useCallback(() => setMix((m) => neutralMix(Object.keys(m.channels))), []);

  return { mix, setChannel, setMaster, reset };
}
