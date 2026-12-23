import { useRef } from "react";

interface Props {
  label: string;
  value: number;
  color: string;
  onChange: (value: number) => void;
}

export const formatPan = (value: number) => {
  const amount = Math.round(Math.abs(value) * 100);
  return amount === 0 ? "C" : `${value < 0 ? "I" : "D"} ${amount}`;
};

const SWEEP = 135;
const point = (degrees: number, radius: number) => {
  const angle = ((degrees - 90) * Math.PI) / 180;
  return `${20 + radius * Math.cos(angle)} ${20 + radius * Math.sin(angle)}`;
};

export function PanKnob({ label, value, color, onChange }: Props) {
  const start = useRef({ x: 0, y: 0, value: 0 });
  const angle = value * SWEEP;
  const set = (next: number) => {
    const limited = Math.min(1, Math.max(-1, next));
    onChange(Math.abs(limited) < 0.03 ? 0 : limited);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Panorama de ${label}`}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={
        value === 0
          ? "Centro"
          : `${Math.round(Math.abs(value) * 100)} % a la ${value < 0 ? "izquierda" : "derecha"}`
      }
      title="Panorama. Arrastra; doble clic para centrar"
      className="flex cursor-ns-resize touch-none flex-col items-center rounded-md select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, y: event.clientY, value };
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const { x, y, value: from } = start.current;
        set(from + (event.clientX - x + y - event.clientY) / 90);
      }}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(event) => {
        const step = {
          ArrowLeft: -0.05,
          ArrowDown: -0.05,
          ArrowRight: 0.05,
          ArrowUp: 0.05,
        }[event.key];
        if (event.key === "Home") onChange(0);
        else if (step) onChange(Math.min(1, Math.max(-1, Math.round((value + step) * 20) / 20)));
        else return;
        event.preventDefault();
      }}
    >
      <svg viewBox="0 0 40 40" className="size-10" aria-hidden fill="none" strokeWidth="3">
        <path
          d={`M${point(-SWEEP, 17)}A17 17 0 1 1 ${point(SWEEP, 17)}`}
          stroke="var(--color-line)"
        />
        {value !== 0 && (
          <path
            d={`M${point(0, 17)}A17 17 0 0 ${value > 0 ? 1 : 0} ${point(angle, 17)}`}
            stroke={`var(${color})`}
          />
        )}
        <circle cx="20" cy="20" r="12" fill="var(--color-line)" />
        <path d={`M${point(angle, 5)}L${point(angle, 11.5)}`} stroke="var(--color-ink)" />
      </svg>
      <span className="text-xs text-dim tabular-nums">{formatPan(value)}</span>
    </div>
  );
}
