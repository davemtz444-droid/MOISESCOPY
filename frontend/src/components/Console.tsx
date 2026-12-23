import { Download, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { type Channel, formatDb, isAudible, type Mix } from "../lib/mixer";
import type { StemPlayer } from "../lib/stemPlayer";
import { REST, stemStyle } from "../lib/stems";
import { Fader, MARKS, markTop } from "./Fader";
import { Meter } from "./Meter";
import { PanKnob } from "./PanKnob";

interface Props {
  player: StemPlayer;
  mix: Mix;
  onChannel: (name: string, changes: Partial<Channel>) => void;
  onMaster: (db: number) => void;
  onDownload: (name: string) => void;
  onReset: () => void;
  /** Instrumentos reconocidos dentro de «Resto». */
  inRest?: string;
}

// Alturas fijas: así los faders de todos los canales, máster incluido, quedan alineados.
const CONTROLS =
  "flex h-[6.25rem] w-full flex-none flex-col items-center justify-center gap-2 sm:h-14 sm:flex-row sm:gap-1.5";
const FOOTER =
  "flex h-16 w-full flex-none flex-col items-center sm:h-10 sm:flex-row sm:justify-center sm:gap-1";

function Scale() {
  return (
    <div aria-hidden className="relative hidden h-full w-6 text-right text-[0.6875rem] text-dim tabular-nums sm:block">
      {MARKS.map((db) => (
        <span key={db} className="absolute right-0 -translate-y-1/2" style={{ top: markTop(db) }}>
          {Math.abs(db)}
        </span>
      ))}
    </div>
  );
}

function Toggle({
  on,
  letter,
  label,
  active,
  onClick,
}: {
  on: boolean;
  letter: string;
  label: string;
  active: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`h-9 flex-1 rounded-md text-sm font-bold transition-colors ${
        on ? active : "bg-raised text-dim hover:bg-line hover:text-ink"
      }`}
    >
      {letter}
    </button>
  );
}

function Strip({
  label,
  color,
  detail,
  dimmed,
  children,
}: {
  label: string;
  color: string;
  /** Lo que se oye dentro, si se sabe. */
  detail?: string;
  dimmed?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={`Canal ${label}`}
      className="flex min-w-[4.25rem] flex-1 flex-col items-center gap-2.5 rounded-lg bg-panel p-1.5 pb-2.5 sm:min-w-[7.25rem]"
    >
      <h3
        title={detail}
        className={`flex h-10 w-full flex-none flex-col items-center justify-center rounded-md px-0.5 leading-tight sm:px-1 transition-colors ${
          dimmed ? "text-dim" : "text-console"
        }`}
        style={{
          background: dimmed
            ? `color-mix(in oklab, var(${color}) 18%, var(--color-panel))`
            : `var(${color})`,
        }}
      >
        <span className="max-w-full truncate text-xs font-bold tracking-tight sm:text-base sm:tracking-normal sm:[font-stretch:112%]">
          {label}
        </span>
        {detail && <span className="max-w-full truncate text-[0.6875rem] font-medium">{detail}</span>}
      </h3>
      {children}
    </section>
  );
}

export function Console({ player, mix, onChannel, onMaster, onDownload, onReset, inRest }: Props) {
  return (
    <div className="flex h-full gap-1.5 overflow-x-auto sm:gap-2">
      {player.stems.map(({ name }) => {
        const channel = mix.channels[name]!;
        const { label, color } = stemStyle(name);
        return (
          <Strip key={name} label={label} color={color}
            detail={name === REST ? inRest : undefined}
            dimmed={!isAudible(mix, name)}
          >
            <div className={CONTROLS}>
              <PanKnob
                label={label}
                value={channel.pan}
                color={color}
                onChange={(pan) => onChannel(name, { pan })}
              />
              <div className="flex w-full max-w-24 gap-1">
              <Toggle
                letter="S"
                label={`Solo ${label}`}
                on={channel.solo}
                active="bg-ink text-console"
                onClick={() => onChannel(name, { solo: !channel.solo })}
              />
              <Toggle
                letter="M"
                label={`Silenciar ${label}`}
                on={channel.mute}
                active="bg-alert text-console"
                onClick={() => onChannel(name, { mute: !channel.mute })}
              />
              </div>
            </div>
            <div className="flex min-h-24 flex-1 justify-center gap-1 sm:gap-1.5">
              <Scale />
              <Fader
                label={label}
                db={channel.db}
                color={color}
                onChange={(db) => onChannel(name, { db })}
              />
              <Meter player={player} name={name} color={color} />
            </div>
            <div className={FOOTER}>
              <output className="w-12 text-center text-sm font-medium tabular-nums">
                {formatDb(channel.db)}
              </output>
              <button
                type="button"
                className="icon-btn size-10!"
                onClick={() => onDownload(name)}
                aria-label={`Descargar ${label} en WAV`}
                title={`Descargar ${label} en WAV`}
              >
                <Download size={16} />
              </button>
            </div>
          </Strip>
        );
      })}
      <Strip label="Máster" color="--color-ink">
        <div className={CONTROLS}>
          <button
            type="button"
            className="icon-btn"
            onClick={onReset}
            aria-label="Restablecer la mezcla"
            title="Restablecer la mezcla"
          >
            <RotateCcw size={18} />
          </button>
        </div>
        <div className="flex min-h-24 flex-1 justify-center gap-1 sm:gap-1.5">
          <Scale />
          <Fader label="máster" db={mix.master} color="--color-ink" onChange={onMaster} />
          <Meter player={player} color="--color-ink" />
        </div>
        <div className={FOOTER}>
          <output className="w-12 text-center text-sm font-medium tabular-nums">
            {formatDb(mix.master)}
          </output>
        </div>
      </Strip>
    </div>
  );
}
