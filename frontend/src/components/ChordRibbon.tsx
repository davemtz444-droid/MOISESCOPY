import { type Grid, type TimedChord, beatPosition, type speller } from "../lib/harmony";

interface Props {
  grid: Grid;
  chords: TimedChord[];
  names: ReturnType<typeof speller>;
  position: number;
  onSeek: (seconds: number) => void;
}

const BEAT_WIDTH = 52;
/** Lo que se ve de lo ya tocado, a la izquierda del cursor. */
const PAST = 72;
/** Pulsos que se dibujan: bastan para la pantalla más ancha. */
const VISIBLE = 60;

/** Acordes que avanzan con la canción. El que suena llega siempre al cursor. */
export function ChordRibbon({ grid, chords, names, position, onSeek }: Props) {
  const now = beatPosition(grid, position);
  // Un margen mínimo: tras saltar a un acorde, el redondeo no debe mostrar el anterior.
  const index = chords.findIndex((c) => c.start <= position + 0.005 && position + 0.005 < c.end);
  const current = chords[index];
  const next = chords.find((chord) => chord.start > position + 0.005);
  const from = Math.floor(now) - 2;
  const until = from + VISIBLE;
  const x = (beat: number) => (beat - from) * BEAT_WIDTH;

  return (
    <div className="flex h-18 flex-none gap-3">
      <div className="flex w-28 flex-none flex-col justify-center sm:w-36" aria-label="Acorde actual">
        <p className="wide truncate text-3xl leading-none font-semibold sm:text-4xl">
          {current ? names.chord(current) : <span className="text-dim">–</span>}
        </p>
        <p className="mt-1.5 truncate text-xs text-dim">
          {current
            ? names.notes(current).join(" ")
            : next
              ? `Sigue ${names.chord(next)}`
              : "Sin acordes"}
        </p>
      </div>
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-console">
        <div
          className="absolute inset-y-0 left-0 will-change-transform"
          style={{ transform: `translateX(${PAST - (now - from) * BEAT_WIDTH}px)` }}
        >
          {chords.map((chord) => {
            const start = beatPosition(grid, chord.start);
            const end = beatPosition(grid, chord.end);
            if (end < from || start > until) return null;
            return (
              <button
                key={chord.start}
                type="button"
                tabIndex={-1}
                onClick={() => onSeek(chord.start)}
                className={`absolute top-1.5 h-11 truncate rounded-md px-2.5 text-left text-lg font-semibold transition-colors ${
                  chord === current ? "bg-ink text-console" : "bg-raised hover:bg-line"
                }`}
                style={{ left: x(start) + 1, width: Math.max(4, (end - start) * BEAT_WIDTH - 2) }}
              >
                {names.chord(chord)}
              </button>
            );
          })}
          {Array.from({ length: VISIBLE }, (_, i) => from + i)
            .filter((beat) => beat >= 0 && beat < grid.beats.length)
            .map((beat) => {
              const strong = (beat - grid.first) % grid.meter === 0;
              return (
                <span
                  key={beat}
                  aria-hidden
                  className={`absolute bottom-1.5 w-0.5 -translate-x-1/2 rounded-full ${
                    strong ? "h-3 bg-ink" : "h-1.5 bg-wave"
                  }`}
                  style={{ left: x(beat) }}
                />
              );
            })}
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink"
          style={{ left: PAST }}
        />
      </div>
    </div>
  );
}
