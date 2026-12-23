import { expect, test } from "vitest";
import { decodeFrames, readHeader } from "./wav";

test("decodifica PCM de 24 bits con signo", () => {
  const bytes = new Uint8Array([0, 0, 0x40, 0, 0, 0xc0, 0xff, 0xff, 0x7f, 0, 0, 0x80]);
  const [left, right] = decodeFrames(bytes.buffer);
  expect(left[0]).toBe(0.5);
  expect(right[0]).toBe(-0.5);
  expect(left[1]).toBeCloseTo(1, 6);
  expect(right[1]).toBe(-1);
});

test("rechaza cabeceras inesperadas", () => {
  expect(() => readHeader(new ArrayBuffer(44))).toThrow("formato");
});
