import { Upload as UploadIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DeleteDialog } from "./components/DeleteDialog";
import { Deck } from "./components/Deck";
import { Library } from "./components/Library";
import { UploadList } from "./components/UploadList";
import { deleteTrack, getLimits, type Limits, listTracks, type Track } from "./lib/api";
import { formatSize } from "./lib/format";
import { usePlayer } from "./lib/usePlayer";
import { useUploads } from "./lib/useUploads";

export function App() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Track | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const player = usePlayer();
  const { load, toggle, clear } = player;
  const currentId = player.track?.id;
  const currentRef = useRef(currentId);
  currentRef.current = currentId;

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      const [nextLimits, nextTracks] = await Promise.all([getLimits(), listTracks()]);
      setLimits(nextLimits);
      setTracks(nextTracks);
      if (nextTracks[0] && !currentRef.current) void load(nextTracks[0], false);
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onReady = useCallback(
    (track: Track) => {
      setTracks((all) => [track, ...(all ?? []).filter((t) => t.id !== track.id)]);
      if (!currentRef.current) void load(track, false);
    },
    [load],
  );
  const { uploads, add, dismiss, retry } = useUploads(limits, onReady);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      if ((event.target as HTMLElement).closest("button, input, dialog")) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  // Se puede soltar un archivo en cualquier punto de la ventana.
  useEffect(() => {
    let depth = 0;
    const withFiles = (handler: (event: DragEvent) => void) => (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      handler(event);
    };
    const listeners = {
      dragenter: withFiles(() => {
        depth++;
        setDragging(true);
      }),
      dragleave: withFiles(() => {
        if (--depth <= 0) setDragging(false);
      }),
      dragover: withFiles(() => {}),
      drop: withFiles((event) => {
        depth = 0;
        setDragging(false);
        add([...(event.dataTransfer?.files ?? [])]);
      }),
    };
    for (const [name, listener] of Object.entries(listeners))
      window.addEventListener(name, listener as EventListener);
    return () => {
      for (const [name, listener] of Object.entries(listeners))
        window.removeEventListener(name, listener as EventListener);
    };
  }, [add]);

  const remove = async (track: Track) => {
    await deleteTrack(track.id);
    setTracks((all) => all?.filter((t) => t.id !== track.id) ?? null);
    if (currentId === track.id) clear();
  };

  const pick = () => picker.current?.click();
  const isEmpty = tracks?.length === 0;
  const constraints =
    limits &&
    `WAV, MP3 o FLAC. Hasta ${formatSize(limits.max_upload_bytes)} y ${limits.max_duration_seconds / 60} minutos.`;

  return (
    <div className="flex min-h-dvh flex-col tall:h-dvh">
      <header className="flex items-center justify-between gap-4 px-4 py-3 sm:px-8">
        <span className="flex items-center gap-3">
          <Mark />
          <span className="wide text-lg font-bold">STEMLAB</span>
        </span>
        {limits && !isEmpty && (
          <button type="button" className="btn btn-primary" onClick={pick}>
            <UploadIcon size={18} />
            Subir canción
          </button>
        )}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={limits?.extensions.join(",")}
          onChange={(event) => {
            add([...(event.currentTarget.files ?? [])]);
            event.currentTarget.value = "";
          }}
        />
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        {loadError ? (
          <div role="alert" className="grid flex-1 place-content-center gap-5 p-8 text-center">
            <p className="max-w-md">{loadError}</p>
            <button type="button" className="btn btn-primary mx-auto" onClick={refresh}>
              Reintentar
            </button>
          </div>
        ) : (
          <>
            {isEmpty ? (
              <div className="flex flex-1 flex-col items-start justify-center gap-6 bg-panel px-4 py-12 sm:px-8 lg:px-16">
                <h1 className="wide max-w-xl text-4xl leading-tight font-semibold text-balance sm:text-6xl">
                  Suelta aquí tu primera canción
                </h1>
                <button type="button" className="btn btn-primary" onClick={pick}>
                  <UploadIcon size={18} />
                  Elegir archivo
                </button>
                <p className="text-dim">{constraints}</p>
              </div>
            ) : (
              <div className="h-72 flex-none bg-panel px-4 py-5 sm:px-8 tall:sm:h-[44dvh]">
                {player.track ? (
                  <Deck key={player.track.id} player={player} track={player.track} />
                ) : (
                  tracks && (
                    <p className="grid h-full place-items-center text-dim">
                      Elige una canción de tu biblioteca.
                    </p>
                  )
                )}
              </div>
            )}

            {(uploads.length > 0 || !isEmpty) && (
              <div className="min-h-0 px-0 py-5 sm:px-4 tall:flex-1 tall:overflow-y-auto">
                {!isEmpty && <h2 className="mb-3 px-4 text-lg font-semibold">Biblioteca</h2>}
                <UploadList uploads={uploads} onDismiss={dismiss} onRetry={retry} />
                {tracks && (
                  <Library
                    tracks={tracks}
                    currentId={currentId}
                    playing={player.playing}
                    onSelect={(track) => (track.id === currentId ? toggle() : load(track, true))}
                    onDelete={setDeleting}
                  />
                )}
              </div>
            )}
          </>
        )}
      </main>

      {dragging && limits && (
        <div className="pointer-events-none fixed inset-0 z-10 grid place-content-center gap-3 bg-console/95 p-8 text-center">
          <p className="wide text-3xl font-semibold sm:text-5xl">Suelta para subir</p>
          <p className="text-dim">{constraints}</p>
        </div>
      )}
      {deleting && (
        <DeleteDialog track={deleting} onConfirm={remove} onClose={() => setDeleting(null)} />
      )}
    </div>
  );
}

/** Cuatro pistas, una por stem. */
function Mark() {
  return (
    <svg viewBox="0 0 16 14" width="24" height="21" aria-hidden>
      <rect width="11" height="2.6" fill="var(--color-vocals)" />
      <rect y="3.8" width="16" height="2.6" fill="var(--color-drums)" />
      <rect y="7.6" width="8" height="2.6" fill="var(--color-bass)" />
      <rect y="11.4" width="13" height="2.6" fill="var(--color-other)" />
    </svg>
  );
}
