import { expect, test } from "vitest";
import { dbToGain, dbToPosition, exportSettings, formatDb, isAudible, neutralMix, positionToDb } from "./mixer";

test("el fader convierte entre posición y dB sin perder precisión", () => {
  expect(positionToDb(0)).toBe(Number.NEGATIVE_INFINITY);
  expect(positionToDb(0.8)).toBe(0);
  expect(positionToDb(1)).toBe(6);
  for (const db of [-60, -40, -20, -6, 0, 3, 6]) {
    expect(positionToDb(dbToPosition(db))).toBeCloseTo(db);
  }
  expect(dbToPosition(Number.NEGATIVE_INFINITY)).toBe(0);
});

test("ganancia y etiqueta", () => {
  expect(dbToGain(0)).toBe(1);
  expect(dbToGain(Number.NEGATIVE_INFINITY)).toBe(0);
  expect(dbToGain(6)).toBeCloseTo(1.995, 2);
  expect([formatDb(0), formatDb(3), formatDb(-12.34)]).toEqual(["0,0", "+3,0", "−12,3"]);
});

test("solo y mute", () => {
  const mix = neutralMix(["a", "b", "c"]);
  expect(isAudible(mix, "a")).toBe(true);
  mix.channels.b!.solo = true;
  expect(["a", "b", "c"].map((n) => isAudible(mix, n))).toEqual([false, true, false]);
  mix.channels.b!.mute = true;
  expect(isAudible(mix, "b")).toBe(false);
});

test("se exporta solo lo que suena", () => {
  const mix = neutralMix(["a", "b"]);
  mix.channels.a = { db: Number.NEGATIVE_INFINITY, pan: -1, mute: false, solo: true };
  expect(exportSettings(mix)).toEqual({ channels: { a: { gain: 0, pan: -1 } }, master: 1 });
  mix.channels.a.solo = false;
  mix.channels.a.mute = true;
  expect(exportSettings(mix).channels).toEqual({ b: { gain: 1, pan: 0 } });
});
