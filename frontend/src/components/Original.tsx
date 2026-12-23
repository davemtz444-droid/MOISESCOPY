import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useMemo, useRef } from "react";
import type { Track } from "../lib/api";
import { describeAudio } from "../lib/format";
import type { OriginalPlayer } from "../lib/player";
import { usePosition } from "../lib/usePlayer";
import { Transport } from "./Transport";
import { Waveform } from "./Waveform";

interface Props {
  track: Track;
  player: OriginalPlayer;
  onSeparate: () => void;
  error: string | null;
}

/** Canción sin separar. */
export function Original({ track, player, onSeparate, error }: Props) {
  const position = usePosition(player);
  const beforeMute = useRef(1);
  const { volume, waveform } = player;
  const lanes = useMemo(
    () => (waveform ? [{ name: "mix", data: waveform, color: "--color-ink" }] : []),
    [waveform],
  );
  const VolumeIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const volumeAction = volume === 0 ? "Activar sonido" : "Silenciar";

  return (
    <div className="flex h-full flex-col gap-3">
      <section
        aria-label="Reproductor"
        className="flex min-h-64 flex-1 flex-col gap-4 bg-panel px-4 py-4 sm:rounded-lg sm:px-5"
      >
        <Transport
          track={track}
          player={player}
          position={position}
          subtitle={track.audio ? describeAudio(track.audio) : ""}
        >
          <div className="hidden items-center md:flex">
            <button
              type="button"
              className="icon-btn"
              aria-label={volumeAction}
              title={volumeAction}
              onClick={() => {
                if (volume > 0) beforeMute.current = volume;
                player.volume = volume > 0 ? 0 : beforeMute.current;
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
              onChange={(event) => {
                player.volume = event.currentTarget.valueAsNumber;
              }}
              aria-label="Volumen"
              className="w-28 accent-ink"
            />
          </div>
        </Transport>
        <Waveform
          lanes={lanes}
          duration={track.audio?.duration_seconds ?? 0}
          position={position}
          onSeek={(seconds) => player.seek(seconds)}
        />
      </section>
      <SeparationPanel track={track} onSeparate={onSeparate} error={error} />
    </div>
  );
}

function SeparationPanel({ track, onSeparate, error }: Omit<Props, "player">) {
  const job = track.separation;
  const active = job?.status === "queued" || job?.status === "processing";
  const failure = error ?? (job?.status === "failed" ? job.error : null);
  const percent = Math.round((job?.progress ?? 0) * 100);

  return (
    <section
      aria-label="Separación"
      className="flex min-h-28 flex-none flex-wrap items-center justify-between gap-x-8 gap-y-4 bg-panel px-4 py-5 sm:rounded-lg sm:px-5"
    >
      {active ? (
        <div className="w-full">
          <p className="flex justify-between gap-4 font-medium">
            {job.status === "queued" ? "En espera del motor de separación" : "Separando la canción"}
            {job.status === "processing" && <span className="tabular-nums">{percent} %</span>}
          </p>
          <progress
            aria-label="Progreso de la separación"
            max={100}
            value={percent}
            className="mt-3 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-raised [&::-moz-progress-bar]:bg-ink [&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-ink [&::-webkit-progress-value]:transition-[width] [&::-webkit-progress-value]:duration-500"
          />
        </div>
      ) : (
        <>
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="text-lg font-semibold">Separa esta canción en cuatro pistas</h2>
            <p
              role={failure ? "alert" : undefined}
              className={`mt-1 text-sm ${failure ? "text-alert" : "text-dim"}`}
            >
              {failure ?? "Voz, batería, bajo y otros, cada una con su fader en la consola."}
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={onSeparate}>
            {failure ? "Reintentar" : "Separar canción"}
          </button>
        </>
      )}
    </section>
  );
}
