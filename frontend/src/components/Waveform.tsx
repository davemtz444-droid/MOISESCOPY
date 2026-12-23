import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import type { WaveformData } from "../lib/api";
import { formatTime, resampleMax, rulerTicks } from "../lib/format";

export interface Lane {
  name: string;
  data: WaveformData;
  color: string;
  label?: string;
  silent?: boolean;
}

interface Props {
  lanes: Lane[];
  duration: number;
  position: number;
  onSeek: (seconds: number) => void;
}

function draw(canvas: HTMLCanvasElement, data: WaveformData, colorVar: string, scale: number) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context || width === 0) return;
  context.fillStyle = getComputedStyle(canvas).getPropertyValue(colorVar);
  const half = height / 2;
  // Dos capas: el pico, tenue, muestra los transitorios; el RMS, sólido, la energía.
  for (const [values, alpha] of [
    [data.peak, 0.42],
    [data.rms, 1],
  ] as const) {
    context.globalAlpha = alpha;
    resampleMax(values, width).forEach((value, x) => {
      const size = Math.max(ratio / 2, Math.min(1, value * scale) * half);
      context.fillRect(x, half - size, 1, size * 2);
    });
  }
}

function LaneView({
  lane,
  progress,
  scale,
}: {
  lane: Lane;
  progress: number;
  scale: number;
}) {
  const rest = useRef<HTMLCanvasElement>(null);
  const played = useRef<HTMLCanvasElement>(null);
  const { data, color } = lane;

  useEffect(() => {
    const canvases = [rest.current!, played.current!];
    const observer = new ResizeObserver(() => {
      for (const canvas of canvases) draw(canvas, data, color, scale);
    });
    observer.observe(canvases[0]!);
    return () => observer.disconnect();
  }, [data, color, scale]);

  return (
    <div
      className={`relative min-h-0 flex-1 overflow-hidden rounded-md transition-opacity ${lane.silent ? "opacity-30" : ""}`}
      style={
        lane.label ? { background: `color-mix(in oklab, var(${color}) 11%, transparent)` } : undefined
      }
    >
      <canvas ref={rest} className="absolute inset-0 size-full opacity-40" />
      <canvas
        ref={played}
        className="absolute inset-0 size-full"
        style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }}
      />
      {lane.label && (
        <span
          className="absolute top-1 left-1 rounded-[3px] px-1.5 text-[0.6875rem] leading-4 font-bold text-console"
          style={{ background: `var(${color})` }}
        >
          {lane.label}
        </span>
      )}
    </div>
  );
}

export function Waveform({ lanes, duration, position, onSeek }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const loaded = lanes.length > 0;
  // La misma ampliación para todas: se ven bien las canciones suaves y se siguen comparando pistas.
  const scale = useMemo(() => {
    const loudest = lanes.reduce(
      (most, lane) => lane.data.peak.reduce((a, b) => Math.max(a, b), most),
      0,
    );
    return loudest > 0 ? Math.min(8, 0.95 / loudest) : 1;
  }, [lanes]);

  useEffect(() => {
    const element = area.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const progress = duration > 0 ? Math.min(1, position / duration) : 0;

  const timeAt = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={area}
        role="slider"
        tabIndex={0}
        aria-label="Posición"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(position)}
        aria-valuetext={`${formatTime(position)} de ${formatTime(duration)}`}
        className={`relative flex flex-1 cursor-text touch-pan-y flex-col gap-1 rounded-sm ${
          lanes.length > 1 ? "min-h-52 tall:lg:min-h-24" : "min-h-24"
        }`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          onSeek(timeAt(event));
        }}
        onPointerMove={(event) => {
          const time = timeAt(event);
          if (event.pointerType === "mouse") setHover(time);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) onSeek(time);
        }}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(event) => {
          const target = {
            ArrowLeft: position - 5,
            ArrowRight: position + 5,
            PageDown: position - 30,
            PageUp: position + 30,
            Home: 0,
            End: duration,
          }[event.key];
          if (target === undefined) return;
          event.preventDefault();
          onSeek(target);
        }}
      >
        {lanes.map((lane) => (
          <LaneView scale={scale} key={lane.name} lane={lane} progress={progress} />
        ))}
        {loaded && (
          <div
            className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink"
            style={{ left: `${progress * 100}%` }}
          />
        )}
        {loaded && hover !== null && (
          <div
            className="pointer-events-none absolute inset-y-0 w-px bg-dim"
            style={{ left: `${(hover / duration) * 100}%` }}
          >
            <span
              className={`absolute top-0 whitespace-nowrap bg-raised px-1.5 py-0.5 text-xs tabular-nums ${
                hover > duration * 0.9 ? "right-1" : "left-1"
              }`}
            >
              {formatTime(hover)}
            </span>
          </div>
        )}
      </div>
      <div aria-hidden className="relative mt-2 h-5 text-xs text-dim tabular-nums">
        {rulerTicks(duration, width).map((tick) => (
          <span
            key={tick}
            className="absolute border-l border-wave pl-1.5 leading-4"
            style={{ left: `${(tick / duration) * 100}%` }}
          >
            {formatTime(tick)}
          </span>
        ))}
      </div>
    </div>
  );
}
