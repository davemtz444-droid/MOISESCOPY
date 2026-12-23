import { type PointerEvent, useRef } from "react";
import { dbToPosition, formatDb, MAX_DB, positionToDb } from "../lib/mixer";

const CAP = 36;
export const MARKS = [6, 0, -6, -12, -20, -30, -50];

/** Altura CSS de un valor en el recorrido; el tirador nunca se sale. */
export const markTop = (db: number) =>
  `calc(${CAP / 2}px + (100% - ${CAP}px) * ${1 - dbToPosition(db)})`;

interface Props {
  label: string;
  db: number;
  color: string;
  onChange: (db: number) => void;
}

export function Fader({ label, db, color, onChange }: Props) {
  const grab = useRef(0);
  const position = dbToPosition(db);

  const valueAt = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - box.top - CAP / 2 - grab.current;
    const next = positionToDb(Math.min(1, Math.max(0, 1 - y / (box.height - CAP))));
    // Pequeño imán en 0 dB: es el valor que más se busca.
    return Math.abs(next) < 0.3 ? 0 : next;
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Nivel de ${label}`}
      aria-orientation="vertical"
      aria-valuemin={-72}
      aria-valuemax={MAX_DB}
      aria-valuenow={Math.max(-72, Math.round(db * 10) / 10)}
      aria-valuetext={db === Number.NEGATIVE_INFINITY ? "Silencio" : `${formatDb(db)} dB`}
      title="Doble clic para volver a 0 dB"
      className="relative h-full w-10 flex-none cursor-ns-resize touch-none rounded-sm select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const box = event.currentTarget.getBoundingClientRect();
        const center = box.top + CAP / 2 + (box.height - CAP) * (1 - position);
        const distance = event.clientY - center;
        // Al coger el tirador no salta; al pulsar el carril va a ese punto.
        grab.current = Math.abs(distance) <= CAP / 2 ? distance : 0;
        if (grab.current === 0) onChange(valueAt(event));
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onChange(valueAt(event));
      }}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(event) => {
        const from = Math.max(-72, db);
        const target = {
          ArrowUp: from + 0.5,
          ArrowRight: from + 0.5,
          ArrowDown: from - 0.5,
          ArrowLeft: from - 0.5,
          PageUp: from + 3,
          PageDown: from - 3,
          Home: Number.NEGATIVE_INFINITY,
          End: MAX_DB,
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        onChange(target <= -72 ? Number.NEGATIVE_INFINITY : Math.min(MAX_DB, target));
      }}
    >
      <div
        className="absolute left-1/2 w-1 -translate-x-1/2 rounded-full bg-console"
        style={{ top: CAP / 2, bottom: CAP / 2 }}
      />
      <div
        className="absolute inset-x-1.5 grid place-items-center rounded-[5px] bg-linear-to-b from-[#eef4f9] via-[#c3d1de] to-[#93a8bc] shadow-[0_3px_7px_rgb(0_0_0/0.5)]"
        style={{ height: CAP, top: `calc((100% - ${CAP}px) * ${1 - position})` }}
      >
        <span
          className="h-1 w-full"
          style={{ background: color === "--color-ink" ? "var(--color-console)" : `color-mix(in oklab, var(${color}) 82%, black)` }}
        />
      </div>
    </div>
  );
}
