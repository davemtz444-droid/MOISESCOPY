import { Pause, Play } from "lucide-react";
import type { ReactNode } from "react";
import type { Track } from "../lib/api";
import { formatTime } from "../lib/format";
import type { Player } from "../lib/player";

interface Props {
  track: Track;
  player: Player;
  position: number;
  subtitle: string;
  children?: ReactNode;
}

export function Transport({ track, player, position, subtitle, children }: Props) {
  const action = player.playing ? "Pausar" : "Reproducir";
  return (
    <>
      <div className="flex items-center gap-2.5 sm:gap-4">
        <button
          type="button"
          onClick={player.toggle}
          aria-label={action}
          title={`${action} (espacio)`}
          className="btn-primary grid size-14 flex-none place-items-center rounded-full transition-colors"
        >
          {player.playing ? (
            <Pause size={24} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={24} fill="currentColor" strokeWidth={0} className="translate-x-0.5" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="wide truncate text-xl font-semibold sm:text-2xl" title={track.title}>
            {track.title}
          </h1>
          <p className="truncate text-sm text-dim">{subtitle}</p>
        </div>
        {children}
        <p className="wide text-right text-lg font-medium tabular-nums sm:text-2xl">
          {formatTime(position)}
          <span className="block text-sm font-normal text-dim">
            {formatTime(track.audio?.duration_seconds ?? 0)}
          </span>
        </p>
      </div>
      {player.error && (
        <p role="alert" className="text-sm text-alert">
          {player.error}
        </p>
      )}
    </>
  );
}
