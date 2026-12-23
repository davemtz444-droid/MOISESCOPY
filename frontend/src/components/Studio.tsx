import { ListMusic, Share } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useMemo, useState } from "react";
import { getHarmony, getStems, type Harmony, type Track } from "../lib/api";
import { describeAudio } from "../lib/format";
import {
  bpmOf,
  buildGrid,
  speller,
  timeChords,
  usePractice,
  usePreferences,
} from "../lib/harmony";
import { isAudible, useMix } from "../lib/mixer";
import type { StemPlayer } from "../lib/stemPlayer";
import { describeInstruments, stemStyle } from "../lib/stems";
import { usePosition } from "../lib/usePlayer";
import { ChordRibbon } from "./ChordRibbon";
import { Console } from "./Console";
import { ExportDialog } from "./ExportDialog";
import { PracticeBar } from "./PracticeBar";
import { StemsDialog } from "./StemsDialog";
import { Transport } from "./Transport";
import { type Lane, Waveform } from "./Waveform";

/** Canción separada: pistas arriba, consola abajo. */
export function Studio({
  track,
  player,
  onSeparate,
}: {
  track: Track;
  player: StemPlayer;
  onSeparate: (stems: string[]) => Promise<string | null>;
}) {
  const names = track.separation?.stems ?? [];
  const { mix, setChannel, setMaster, reset } = useMix(track.id, names);
  const [choosing, setChoosing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => player.setMix(mix), [player, mix]);

  const [practice, setPractice] = usePractice(track.id);
  const [preferences, setPreferences] = usePreferences();
  const [harmony, setHarmony] = useState<Harmony | null>(null);
  const [harmonyError, setHarmonyError] = useState(false);
  useEffect(() => {
    if (track.harmony !== "ready") return;
    let active = true;
    getHarmony(track.id).then(
      (result) => active && setHarmony(result),
      () => active && setHarmonyError(true),
    );
    return () => {
      active = false;
    };
  }, [track.id, track.harmony]);

  const grid = useMemo(() => harmony && buildGrid(harmony, practice), [harmony, practice]);
  const duration = track.audio?.duration_seconds ?? 0;
  const chords = useMemo(() => harmony && timeChords(harmony, duration), [harmony, duration]);
  const spelling = useMemo(
    () => harmony && speller(harmony.key, practice.semitones, preferences.notation),
    [harmony, practice.semitones, preferences.notation],
  );

  const { semitones, speed } = practice;
  useEffect(() => player.setPlayback({ semitones, speed }), [player, semitones, speed]);
  useEffect(() => player.setGrid(grid), [player, grid]);
  const { metronome, volume, countIn } = preferences;
  useEffect(
    () => player.setMetronome({ on: metronome, volume, countIn }),
    [player, metronome, volume, countIn],
  );

  const { stems } = player;
  const lanes = useMemo(
    () =>
      stems.map(
        (stem): Lane => ({
          name: stem.name,
          data: stem.waveform,
          ...stemStyle(stem.name),
          silent: !isAudible(mix, stem.name),
        }),
      ),
    [stems, mix],
  );

  const download = async (name: string) => {
    setDownloadError(null);
    try {
      // Se pide en el momento: la URL temporal guardada puede haber caducado.
      const stem = (await getStems(track.id)).find((s) => s.name === name);
      if (stem) window.location.assign(stem.download.url);
    } catch (reason) {
      setDownloadError((reason as Error).message);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <section aria-label="Pistas" className="flex min-h-0 flex-1 flex-col gap-3 bg-panel px-4 py-4 sm:rounded-lg sm:px-5">
        <StudioTimeline
          track={track}
          player={player}
          lanes={lanes}
          onExport={() => setExporting(true)}
          onChoose={() => setChoosing(true)}
          toolbar={
            <PracticeBar
              practice={practice}
              onPractice={setPractice}
              preferences={preferences}
              onPreferences={setPreferences}
              keyName={spelling?.key ?? null}
              bpm={grid && bpmOf(grid)}
              meter={grid?.meter ?? null}
            />
          }
          chords={
            grid && chords && spelling
              ? { grid, chords, names: spelling }
              : harmonyError || track.harmony === "failed"
                ? "No se pudieron detectar los acordes de esta canción."
                : "Analizando los acordes. Puedes escuchar mientras tanto."
          }
        />
      </section>
      {downloadError && (
        <p role="alert" className="px-4 text-sm text-alert">
          {downloadError}
        </p>
      )}
      <section aria-label="Consola" className="h-[30rem] flex-none px-2 sm:h-[26rem] sm:px-0 tall:lg:h-[44%]">
        {stems.length > 0 && (
          <Console
            player={player}
            mix={mix}
            onChannel={setChannel}
            onMaster={setMaster}
            onDownload={download}
            onReset={reset}
            inRest={describeInstruments(track.instruments ?? []).rest}
          />
        )}
      </section>
      {choosing && (
        <StemsDialog track={track} onSeparate={onSeparate} onClose={() => setChoosing(false)} />
      )}
      {exporting && (
        <ExportDialog
          track={track}
          mix={mix}
          altered={semitones !== 0 || speed !== 1}
          onClose={() => setExporting(false)} />
      )}
    </div>
  );
}

/** Aparte para que la posición no repinte la consola en cada fotograma. */
function StudioTimeline({
  track,
  player,
  lanes,
  onExport,
  onChoose,
  toolbar,
  chords,
}: {
  track: Track;
  player: StemPlayer;
  lanes: Lane[];
  onExport: () => void;
  onChoose: () => void;
  toolbar: ReactNode;
  chords: string | Pick<ComponentProps<typeof ChordRibbon>, "grid" | "chords" | "names">;
}) {
  const position = usePosition(player);
  return (
    <>
      <Transport
        track={track}
        player={player}
        position={position}
        subtitle={player.buffering ? "Cargando audio" : track.audio ? describeAudio(track.audio) : ""}
      >
        <button
          type="button"
          className="btn btn-quiet px-3 sm:px-4"
          onClick={onChoose}
          aria-label="Cambiar pistas"
          title="Cambiar pistas"
        >
          <ListMusic size={18} />
          <span className="hidden xl:inline">Cambiar pistas</span>
        </button>
        <button
          type="button"
          className="btn btn-quiet px-3 sm:px-4"
          onClick={onExport}
          aria-label="Exportar"
          title="Exportar"
        >
          <Share size={18} />
          <span className="hidden sm:inline">Exportar</span>
        </button>
      </Transport>
      {toolbar}
      {typeof chords === "string" ? (
        <p role="status" className="text-sm text-dim">
          {chords}
        </p>
      ) : (
        <ChordRibbon {...chords} position={position} onSeek={(seconds) => player.seek(seconds)} />
      )}
      <Waveform
        lanes={lanes}
        duration={track.audio?.duration_seconds ?? 0}
        position={position}
        onSeek={(seconds) => player.seek(seconds)}
      />
    </>
  );
}
