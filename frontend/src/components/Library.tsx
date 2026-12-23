import { AudioLines, Play, Trash2 } from "lucide-react";
import type { Track } from "../lib/api";
import { describeAudio, formatSize, formatTime } from "../lib/format";

interface Props {
  tracks: Track[];
  currentId: string | undefined;
  playing: boolean;
  onSelect: (track: Track) => void;
  onDelete: (track: Track) => void;
}

export function Library({ tracks, currentId, playing, onSelect, onDelete }: Props) {
  return (
    <ul>
      {tracks.map((track) => {
        const current = track.id === currentId;
        return (
          <li
            key={track.id}
            className={`flex items-center rounded-lg pr-2 transition-colors ${
              current ? "bg-panel" : "hover:bg-panel/60"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelect(track)}
              aria-current={current || undefined}
              className="grid min-h-16 min-w-0 flex-1 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-4 rounded-lg px-4 text-left md:grid-cols-[1.25rem_minmax(0,1fr)_12rem_5rem_4rem]"
            >
              {current && playing ? (
                <AudioLines size={18} aria-label="Reproduciendo" />
              ) : (
                <Play size={16} className="text-dim" aria-hidden />
              )}
              <span className="min-w-0">
                <span className="block truncate font-medium">{track.title}</span>
                <span className="block truncate text-sm text-dim md:hidden">
                  {track.audio && describeAudio(track.audio)}
                </span>
              </span>
              <span className="hidden text-sm text-dim md:block">
                {track.audio && describeAudio(track.audio)}
              </span>
              <span className="hidden text-right text-sm text-dim tabular-nums md:block">
                {formatSize(track.size_bytes)}
              </span>
              <span className="text-right text-sm tabular-nums">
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
