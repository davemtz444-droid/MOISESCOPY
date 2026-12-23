import { describe, expect, it } from "vitest";
import type { Harmony } from "./api";
import { beatPosition, bpmOf, buildGrid, type Practice, speller, timeChords } from "./harmony";

const harmony: Harmony = {
  beats: Array.from({ length: 17 }, (_, i) => 1 + i * 0.5),
  meter: 4,
  downbeat: 1,
  key: { tonic: 9, mode: "minor" },
  chords: [
    { start: 1, end: 5, root: 9, quality: "min" },
    { start: 5, end: 17, root: 5, quality: "maj" },
  ],
};
const practice: Practice = { semitones: 0, speed: 1, beatFactor: 1, meter: null, shift: 0 };

describe("rejilla", () => {
  it("conserva dónde empieza el compás al doblar o partir el pulso", () => {
    const normal = buildGrid(harmony, practice);
    const double = buildGrid(harmony, { ...practice, beatFactor: 2 });
    const half = buildGrid(harmony, { ...practice, beatFactor: 0.5 });
    expect([normal, double, half].map(bpmOf)).toEqual([120, 240, 60]);
    for (const grid of [normal, double, half]) expect(grid.beats[grid.first]).toBe(1.5);
  });

  it("mueve el uno y cambia el compás", () => {
    expect(buildGrid(harmony, { ...practice, shift: -2 }).first).toBe(3);
    expect(buildGrid(harmony, { ...practice, meter: 3, shift: 2 }).first).toBe(0);
  });

  it("sitúa cualquier instante en pulsos", () => {
    const grid = buildGrid(harmony, practice);
    expect([0, 1, 1.75, 9, 10].map((t) => beatPosition(grid, t))).toEqual([-2, 0, 1.5, 16, 18]);
  });

  it("el último acorde llega al final de la canción", () => {
    expect(timeChords(harmony, 12).map((c) => [c.start, c.end])).toEqual([[1.5, 3.5], [3.5, 12]]);
    expect(timeChords({ ...harmony, chords: [{ start: 5, end: 40, root: 5, quality: "maj" }] }, 12)[0]!.end).toBe(12);
  });
});

describe("nombres", () => {
  const names = (tonic: number, mode: "major" | "minor", semitones = 0) =>
    speller({ tonic, mode }, semitones, "latin");

  it("elige sostenidos o bemoles según la tonalidad", () => {
    expect(names(4, "major").chord({ root: 8, quality: "min" })).toBe("Sol♯m");
    expect(names(5, "major").chord({ root: 10, quality: "maj" })).toBe("Si♭");
    expect(names(2, "minor").chord({ root: 10, quality: "maj" })).toBe("Si♭");
  });

  it("transpone acordes, notas y tonalidad", () => {
    const up = speller(harmony.key, 3, "english");
    expect(up.key).toBe("C menor");
    expect(up.chord({ root: 5, quality: "7" })).toBe("A♭7");
    expect(up.notes({ root: 9, quality: "min" })).toEqual(["C", "E♭", "G"]);
  });
});
