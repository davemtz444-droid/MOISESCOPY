import { useEffect, useMemo, useState } from "react";
import { getStems, type Track } from "../lib/api";
import { describeAudio } from "../lib/format";
import { isAudible, useMix } from "../lib/mixer";
import type { StemPlayer } from "../lib/stemPlayer";
import { stemStyle } from "../lib/stems";
import { usePosition } from "../lib/usePlayer";
import { Console } from "./Console";
import { Transport } from "./Transport";
import { type Lane, Waveform } from "./Waveform";

/** Canción separada: pistas arriba, consola abajo. */
export function Studio({ track, player }: { track: Track; player: StemPlayer }) {
  const names = track.separation?.stems ?? [];
  const { mix, setChannel, setMaster, reset } = useMix(track.id, names);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => player.setMix(mix), [player, mix]);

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
        <StudioTimeline track={track} player={player} lanes={lanes} />
      </section>
      {downloadError && (
        <p role="alert" className="px-4 text-sm text-alert">
          {downloadError}
        </p>
      )}
      <section aria-label="Consola" className="h-[30rem] flex-none px-2 sm:h-[26rem] sm:px-0 tall:lg:h-[48%]">
        {stems.length > 0 && (
          <Console
            player={player}
            mix={mix}
            onChannel={setChannel}
            onMaster={setMaster}
            onDownload={download}
            onReset={reset}
          />
        )}
      </section>
    </div>
  );
}

/** Aparte para que la posición no repinte la consola en cada fotograma. */
function StudioTimeline({
  track,
  player,
  lanes,
}: {
  track: Track;
  player: StemPlayer;
  lanes: Lane[];
}) {
  const position = usePosition(player);
  return (
    <>
      <Transport
        track={track}
        player={player}
        position={position}
        subtitle={player.buffering ? "Cargando audio" : track.audio ? describeAudio(track.audio) : ""}
      />
      <Waveform
        lanes={lanes}
        duration={track.audio?.duration_seconds ?? 0}
        position={position}
        onSeek={(seconds) => player.seek(seconds)}
      />
    </>
  );
}
