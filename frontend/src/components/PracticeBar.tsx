import { Metronome, Minus, Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  MAX_SEMITONES,
  MAX_SPEED,
  METERS,
  MIN_SPEED,
  type Practice,
  type Preferences,
} from "../lib/harmony";

interface Props {
  practice: Practice;
  onPractice: (changes: Partial<Practice>) => void;
  preferences: Preferences;
  onPreferences: (changes: Partial<Preferences>) => void;
  /** Tonalidad ya transpuesta. */
  keyName: string | null;
  /** Tempo original, si se detectó. */
  bpm: number | null;
  /** Compás en uso, si se detectó el pulso. */
  meter: number | null;
}

const clampSpeed = (speed: number) => Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));

/** Tono, velocidad y metrónomo. */
export function PracticeBar(props: Props) {
  const { practice, onPractice, preferences, onPreferences, keyName, bpm, meter } = props;
  const { semitones, speed } = practice;
  const shift = semitones === 0 ? "Original" : `${semitones > 0 ? "+" : "−"}${Math.abs(semitones)}`;
  const percent = `${Math.round(speed * 100)} %`;
  /** De un BPM en uno; sin tempo detectado, de 5 en 5 %. */
  const step = (direction: 1 | -1) =>
    onPractice({
      speed: clampSpeed(
        bpm ? (Math.round(bpm * speed) + direction) / bpm : Math.round(speed * 20 + direction) / 20,
      ),
    });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Stepper
        label="Tono"
        value={keyName ?? shift}
        detail={keyName ? shift : null}
        onDown={semitones > -MAX_SEMITONES ? () => onPractice({ semitones: semitones - 1 }) : null}
        onUp={semitones < MAX_SEMITONES ? () => onPractice({ semitones: semitones + 1 }) : null}
        width="w-28"
      />
      <Stepper
        label="Velocidad"
        value={bpm ? `${Math.round(bpm * speed)} BPM` : percent}
        detail={bpm ? percent : null}
        onDown={speed > MIN_SPEED ? () => step(-1) : null}
        onUp={speed < MAX_SPEED ? () => step(1) : null}
        width="w-24"
      >
        <input
          type="range"
          aria-label="Velocidad"
          aria-valuetext={percent}
          min={MIN_SPEED * 100}
          max={MAX_SPEED * 100}
          step={5}
          value={Math.round(speed * 100)}
          onChange={(event) => onPractice({ speed: Number(event.target.value) / 100 })}
          className="hidden w-24 accent-ink sm:block"
        />
      </Stepper>
      {(semitones !== 0 || speed !== 1) && (
        <button
          type="button"
          className="icon-btn"
          onClick={() => onPractice({ semitones: 0, speed: 1 })}
          aria-label="Volver al tono y la velocidad originales"
          title="Volver al tono y la velocidad originales"
        >
          <RotateCcw size={18} />
        </button>
      )}
      {meter && (
        <div className="flex items-center gap-2 sm:ml-auto">
          {preferences.metronome && (
            <input
              type="range"
              aria-label="Volumen del metrónomo"
              title="Volumen del metrónomo"
              min={0}
              max={1}
              step={0.05}
              value={preferences.volume}
              onChange={(event) => onPreferences({ volume: Number(event.target.value) })}
              className="w-20 accent-ink"
            />
          )}
          <button
            type="button"
            aria-pressed={preferences.metronome}
            onClick={() => onPreferences({ metronome: !preferences.metronome })}
            className={`btn px-3 ${preferences.metronome ? "btn-primary" : "btn-quiet"}`}
          >
            <Metronome size={18} />
            Metrónomo
          </button>
          <Adjust {...props} meter={meter} />
        </div>
      )}
    </div>
  );
}

function Stepper({
  label,
  value,
  detail,
  onDown,
  onUp,
  width,
  children,
}: {
  label: string;
  value: string;
  detail: string | null;
  onDown: (() => void) | null;
  onUp: (() => void) | null;
  width: string;
  children?: ReactNode;
}) {
  const button = "grid size-11 flex-none place-items-center rounded-lg hover:bg-line disabled:opacity-35";
  return (
    <div role="group" aria-label={label} className="flex items-center rounded-lg bg-raised">
      <button
        type="button"
        className={button}
        disabled={!onDown}
        onClick={onDown ?? undefined}
        aria-label={`Bajar ${label.toLowerCase()}`}
      >
        <Minus size={18} />
      </button>
      <p className={`${width} text-center leading-tight`} aria-live="polite">
        <span className="block truncate text-[0.9375rem] font-semibold tabular-nums">{value}</span>
        <span className="block text-xs text-dim tabular-nums">
          {label}
          {detail && ` ${detail === "Original" ? "original" : detail}`}
        </span>
      </p>
      {children}
      <button
        type="button"
        className={button}
        disabled={!onUp}
        onClick={onUp ?? undefined}
        aria-label={`Subir ${label.toLowerCase()}`}
      >
        <Plus size={18} />
      </button>
    </div>
  );
}

/** Correcciones del pulso y opciones de lectura. No es modal: se ajusta mientras suena. */
function Adjust({
  practice,
  onPractice,
  preferences,
  onPreferences,
  meter,
}: Props & { meter: number }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        className="icon-btn bg-raised"
        aria-expanded={open}
        aria-label="Ajustar pulso y acordes"
        title="Ajustar pulso y acordes"
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal size={18} />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Ajustar pulso y acordes"
          className="absolute top-full right-0 z-10 mt-2 flex w-72 flex-col gap-4 rounded-xl bg-raised p-4 shadow-xl shadow-black/40"
        >
          <Choice
            label="Pulso"
            options={[
              { value: 0.5, label: "Mitad" },
              { value: 1, label: "Detectado" },
              { value: 2, label: "Doble" },
            ]}
            value={practice.beatFactor}
            onChange={(beatFactor) => onPractice({ beatFactor: beatFactor as 0.5 | 1 | 2 })}
          />
          <Choice
            label="Tiempos por compás"
            options={METERS.map((value) => ({ value, label: String(value) }))}
            value={meter}
            onChange={(value) => onPractice({ meter: value })}
          />
          <div>
            <p className="mb-1.5 text-sm text-dim">Primer tiempo del compás</p>
            <button
              type="button"
              className="btn w-full bg-line hover:bg-wave"
              onClick={() => onPractice({ shift: (practice.shift + 1) % meter })}
            >
              Mover un pulso
            </button>
          </div>
          <Choice
            label="Nombres de los acordes"
            options={[
              { value: "latin", label: "Do Re Mi" },
              { value: "english", label: "C D E" },
            ]}
            value={preferences.notation}
            onChange={(notation) => onPreferences({ notation })}
          />
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              className="size-5 accent-ink"
              checked={preferences.countIn}
              onChange={(event) => onPreferences({ countIn: event.target.checked })}
            />
            Contar un compás antes de empezar
          </label>
        </div>
      )}
    </div>
  );
}

function Choice<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5 text-sm text-dim">{label}</p>
      <div className="flex gap-1">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
            className={`min-h-10 flex-1 rounded-md px-1 text-sm font-medium ${
              option.value === value ? "bg-ink text-console" : "bg-line hover:bg-wave"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
