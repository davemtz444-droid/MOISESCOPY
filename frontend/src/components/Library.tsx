import { AudioLines, Play, Trash2 } from "lucide-react";
import type { Track } from "../lib/api";
import { formatTime } from "../lib/format";
import { Mark } from "./Mark";

interface Props {
  tracks: Track[];
  currentId: string | undefined;
  playing: boolean;
  onSelect: (track: Track) => void;
  onDelete: (track: Track) => void;
}

function statusText({ separation: job, instruments, listening }: Track): string {
  const separating = job?.status === "queued" || job?.status === "processing";
  if (!separating && instruments === null && listening !== null) return "Detectando instrumentos";
  switch (job?.status) {
    case "queued":
      return "En espera";
    case "processing":
      return `Separando ${Math.round(job.progress * 100)} %`;
    case "succeeded":
      return `${job.stems.length} pistas`;
    case "failed":
      return "No se pudo separar";
    default:
      return "Sin separar";
  }
}

export function Library({ tracks, currentId, playing, onSelect, onDelete }: Props) {
  return (
    <ul>
      {tracks.map((track) => {
        const current = track.id === currentId;
        const job = track.separation;
        return (
          <li
            key={track.id}
            className={`group flex items-center rounded-lg transition-colors ${
              current ? "bg-raised" : "hover:bg-raised/50"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelect(track)}
              aria-current={current || undefined}
              className="grid min-h-16 min-w-0 flex-1 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg pr-1 pl-3 text-left"
            >
              {current && playing ? (
                <AudioLines size={18} aria-label="Reproduciendo" />
              ) : job?.status === "succeeded" ? (
                <Mark width={18} />
              ) : (
                <Play size={16} className="text-dim" aria-hidden />
              )}
              <span className="min-w-0">
                <span className="block truncate font-medium" title={track.title}>
                  {track.title}
                </span>
                <span
                  className={`block truncate text-sm tabular-nums ${
                    job?.status === "failed" ? "text-alert" : "text-dim"
                  }`}
                >
                  {statusText(track)}
                </span>
              </span>
              <span className="text-sm text-dim tabular-nums">
                {formatTime(track.audio?.duration_seconds ?? 0)}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onDelete(track)}
              aria-label={`Eliminar ${track.title}`}
              title="Eliminar"
              className="icon-btn"
            >
              <Trash2 size={18} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
