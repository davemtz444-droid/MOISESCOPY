/** Lo que el reproductor asume de los WAV que escribe el worker: PCM de 24 bits, estéreo. */
export const HEADER_BYTES = 44;
export const FRAME_BYTES = 6;

export function readHeader(data: ArrayBuffer): { sampleRate: number; frames: number } {
  const view = new DataView(data);
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(data, offset, 4));
  if (
    data.byteLength < HEADER_BYTES ||
    tag(0) !== "RIFF" ||
    tag(36) !== "data" ||
    view.getUint16(22, true) !== 2 ||
    view.getUint16(34, true) !== 24
  )
    throw new Error("El archivo del stem no tiene el formato esperado.");
  return {
    sampleRate: view.getUint32(24, true),
    frames: Math.floor(view.getUint32(40, true) / FRAME_BYTES),
  };
}

/** Separa los canales de un tramo de PCM de 24 bits intercalado. */
export function decodeFrames(data: ArrayBuffer): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const bytes = new Uint8Array(data);
  const frames = Math.floor(bytes.length / FRAME_BYTES);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  // Se coloca en los 24 bits altos de un entero de 32 para conservar el signo.
  const sample = (at: number) =>
    ((bytes[at]! << 8) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 24)) / 2147483648;
  for (let i = 0, at = 0; i < frames; i++, at += FRAME_BYTES) {
    left[i] = sample(at);
    right[i] = sample(at + 3);
  }
  return [left, right];
}
