import { useEffect, useRef, useState } from "react";
import { dbToPosition } from "../lib/mixer";
import type { StemPlayer } from "../lib/stemPlayer";

const FALL_DB_PER_SECOND = 28;
const HOLD_MS = 1200;
const FLOOR = -72;

interface Props {
  player: StemPlayer;
  /** Sin nombre, mide el máster y avisa si satura. */
  name?: string;
  color: string;
}

/** Medidor de pico estéreo sobre la misma escala que el fader. */
export function Meter({ player, name, color }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [clipped, setClipped] = useState(false);
  const { playing } = player;
  const isMaster = name === undefined;

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d")!;
    const styles = getComputedStyle(element);
    const paint = styles.getPropertyValue(color);
    const empty = styles.getPropertyValue("--color-console");
    const ink = styles.getPropertyValue("--color-ink");
    const alert = styles.getPropertyValue("--color-alert");
    const bars = [0, 1].map(() => ({ level: FLOOR, hold: FLOOR, heldAt: 0 }));
    let last = performance.now();
    let frame = 0;

    const loop = (now: number) => {
      const ratio = window.devicePixelRatio || 1;
      const width = Math.round(element.clientWidth * ratio);
      const height = Math.round(element.clientHeight * ratio);
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
      }
      const fall = ((now - last) / 1000) * FALL_DB_PER_SECOND;
      last = now;
      const y = (db: number) => Math.round(height * (1 - dbToPosition(db)));
      const gap = Math.max(1, Math.round(ratio));
      const barWidth = Math.floor((width - gap) / 2);
      context.clearRect(0, 0, width, height);

      player.levels(name).forEach((value, side) => {
        const bar = bars[side]!;
        const db = value > 0 ? Math.max(FLOOR, 20 * Math.log10(value)) : FLOOR;
        bar.level = Math.max(db, bar.level - fall, FLOOR);
        if (db >= bar.hold || now - bar.heldAt > HOLD_MS) {
          bar.hold = db >= bar.hold ? db : Math.max(bar.level, bar.hold - fall);
          if (db >= bar.hold) bar.heldAt = now;
        }
        if (isMaster && value > 1) setClipped(true);

        const x = side * (barWidth + gap);
        context.fillStyle = empty;
        context.fillRect(x, 0, barWidth, height);
        if (bar.level > FLOOR) {
          context.fillStyle = paint;
          context.fillRect(x, y(bar.level), barWidth, height);
          if (bar.level > 0) {
            context.fillStyle = alert;
            context.fillRect(x, y(bar.level), barWidth, y(0) - y(bar.level));
          }
        }
        if (bar.hold > FLOOR) {
          context.fillStyle = ink;
          context.fillRect(x, y(bar.hold), barWidth, Math.ceil(ratio * 1.5));
        }
      });
      // En pausa sigue solo hasta que las barras terminan de caer.
      if (playing || bars.some((bar) => bar.hold > FLOOR)) frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [player, name, color, playing, isMaster]);

  return (
    <div className="relative h-full py-[18px]">
      <canvas ref={canvas} aria-hidden className="h-full w-3 rounded-[2px] sm:w-4" />
      {clipped && (
        <button
          type="button"
          onClick={() => setClipped(false)}
          title="El máster saturó. Baja su nivel y pulsa para borrar el aviso"
          aria-label="El máster saturó. Borrar aviso"
          className="absolute -top-1.5 left-1/2 grid h-6 -translate-x-1/2 place-items-center rounded-sm bg-alert px-1 text-[0.6875rem] font-bold whitespace-nowrap text-console"
        >
          CLIP
        </button>
      )}
    </div>
  );
}
