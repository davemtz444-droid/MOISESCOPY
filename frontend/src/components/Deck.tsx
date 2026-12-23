import { Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import { useRef } from "react";
import type { Track } from "../lib/api";
import { describeAudio, formatTime } from "../lib/format";
import { type Player, usePosition } from "../lib/usePlayer";
import { Waveform } from "./Waveform";

export function Deck({ player, track }: { player: Player; track: Track }) {
  const position = usePosition(player.audio);
  const duration = track.audio?.duration_seconds ?? 0;
  const beforeMute = useRef(1);
  const { volume, setVolume } = player;
  const VolumeIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <section aria-label="Reproductor" className="flex h-full flex-col gap-4">
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={player.toggle}
          aria-label={player.playing ? "Pausar" : "Reproducir"}
          title={`${player.playing ? "Pausar" : "Reproducir"} (espacio)`}
          className="btn-primary grid size-14 flex-none place-items-center rounded-full transition-colors"
        >
          {player.playing ? (
            <Pause size={24} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={24} fill="currentColor" strokeWidth={0} className="translate-x-0.5" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="wide truncate text-xl font-semibold sm:text-3xl" title={track.title}>
            {track.title}
          </h1>
          <p className="truncate text-sm text-dim">{track.audio && describeAudio(track.audio)}</p>
        </div>
        <div className="hidden items-center md:flex">
          <button
            type="button"
            className="icon-btn"
            aria-label={volume === 0 ? "Activar sonido" : "Silenciar"}
            title={volume === 0 ? "Activar sonido" : "Silenciar"}
            onClick={() => {
              if (volume > 0) beforeMute.current = volume;
              setVolume(volume > 0 ? 0 : beforeMute.current);
            }}
          >
            <VolumeIcon size={20} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
            aria-label="Volumen"
            className="w-28 accent-ink"
          />
        </div>
        <p className="wide text-right text-lg font-medium tabular-nums sm:text-2xl">
          {formatTime(position)}
          <span className="block text-sm font-normal text-dim">{formatTime(duration)}</span>
        </p>
      </div>
      {player.error && (
        <p role="alert" className="text-sm text-alert">
          {player.error}
        </p>
      )}
      <Waveform
        data={player.waveform}
        duration={duration}
        position={position}
        onSeek={player.seek}
      />
    </section>
  );
}
