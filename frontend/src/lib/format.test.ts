import { expect, test } from "vitest";
import { checkFile, formatTime, resampleMax, rulerTicks } from "./format";

test("formatTime", () => {
  expect(formatTime(0)).toBe("0:00");
  expect(formatTime(65.9)).toBe("1:05");
  expect(formatTime(Number.NaN)).toBe("0:00");
});

test("rulerTicks usa pasos redondos separados", () => {
  expect(rulerTicks(60, 480)).toEqual([0, 10, 20, 30, 40, 50]);
  expect(rulerTicks(0, 480)).toEqual([]);
  expect(rulerTicks(900, 300)).toEqual([0, 300, 600]);
});

test("resampleMax conserva los picos al reducir y al ampliar", () => {
  expect(resampleMax([0, 1, 0, 0.5], 2)).toEqual([1, 0.5]);
  expect(resampleMax([0.2, 0.8], 4)).toEqual([0.2, 0.2, 0.8, 0.8]);
});

test("checkFile", () => {
  const limits = { extensions: [".wav", ".mp3"], max_upload_bytes: 1024 ** 2 };
  expect(checkFile({ name: "A.WAV", size: 10 }, limits)).toBeNull();
  expect(checkFile({ name: "a.ogg", size: 10 }, limits)).toMatch("Formato");
  expect(checkFile({ name: "a.mp3", size: 2 * 1024 ** 2 }, limits)).toMatch("máximo");
  expect(checkFile({ name: "a.mp3", size: 0 }, limits)).toMatch("vacío");
});
