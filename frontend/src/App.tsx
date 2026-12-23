import { Upload as UploadIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DeleteDialog } from "./components/DeleteDialog";
import { Library } from "./components/Library";
import { Mark } from "./components/Mark";
import { Original } from "./components/Original";
import { Studio } from "./components/Studio";
import { UploadList } from "./components/UploadList";
import { deleteTrack, getLimits, type Limits, listTracks, separateTrack, type Track } from "./lib/api";
import { formatSize } from "./lib/format";
import { forgetPractice } from "./lib/harmony";
import { forgetMix } from "./lib/mixer";
import { StemPlayer } from "./lib/stemPlayer";
import { usePlayer } from "./lib/usePlayer";
import { useUploads } from "./lib/useUploads";

export function App() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Track | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const [currentId, setCurrentId] = useState<string>();
  const [separateError, setSeparateError] = useState<string | null>(null);

  const current = tracks?.find((track) => track.id === currentId);
  const { player, autoplay } = usePlayer(
    current?.id,
    current?.separation?.status === "succeeded",
  );

  const playingRef = useRef(false);
  playingRef.current = player?.playing ?? false;

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      const [nextLimits, nextTracks] = await Promise.all([getLimits(), listTracks()]);
      setLimits(nextLimits);
      setTracks(nextTracks);
      setCurrentId((id) => id ?? nextTracks[0]?.id);
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onReady = useCallback((track: Track) => {
    setTracks((all) => [track, ...(all ?? []).filter((t) => t.id !== track.id)]);
    // Abre la canción recién subida, salvo que haya otra sonando.
    setCurrentId((id) => (id && playingRef.current ? id : track.id));
  }, []);
  const { uploads, add, dismiss, retry } = useUploads(limits, onReady);

  // Consulta el progreso mientras haya separaciones en curso.
  const separating = tracks?.some(
    ({ separation: job, harmony, instruments }) =>
      instruments === null ||
      job?.status === "queued" ||
      job?.status === "processing" ||
      // Las canciones separadas antes de existir los acordes se analizan solas.
      (job?.status === "succeeded" && harmony === null),
  );
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!separating) return;
    let failures = 0;
    let active = true;
    let timer = 0;
    const poll = async () => {
      // Un fallo puntual de red no interrumpe el seguimiento.
      const next = await listTracks().catch(() => null);
      if (!active) return;
      failures = next ? 0 : failures + 1;
      setOffline(failures >= 3);
      const jobs = new Map(next?.map((track) => [track.id, track]));
      // Solo se actualizan los trabajos: no debe pisar cargas o borrados simultáneos.
      setTracks(
        (all) =>
          all?.map((t) => {
            const job = jobs.get(t.id);
            return job ? { ...t, separation: job.separation, harmony: job.harmony, instruments: job.instruments, listening: job.listening } : t;
          }) ?? null,
      );
      timer = window.setTimeout(poll, 1500);
    };
    timer = window.setTimeout(poll, 1000);
    return () => {
      active = false;
      setOffline(false);
      window.clearTimeout(timer);
    };
  }, [separating]);

  /** Devuelve el mensaje de error, si lo hay. */
  const separate = async (track: Track, stems: string[]): Promise<string | null> => {
    setSeparateError(null);
    try {
      const next = await separateTrack(track.id, stems);
      setTracks((all) => all?.map((t) => (t.id === next.id ? next : t)) ?? null);
      return null;
    } catch (error) {
      setSeparateError((error as Error).message);
      return (error as Error).message;
    }
  };

  const select = (track: Track) => {
    if (track.id === currentId) return player?.toggle();
    setSeparateError(null);
    autoplay.current = true;
    setCurrentId(track.id);
  };

  const toggle = player?.toggle;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      const target = event.target as HTMLElement;
      if (target.closest("button, input:not([type=range]), dialog")) return;
      event.preventDefault();
      toggle?.();
    };
    // Tras un clic de ratón, el botón no retiene el foco: espacio siempre es reproducir.
    // Quien navega con el teclado sí lo conserva (`detail` es 0).
    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest("button");
      if (event.detail > 0 && button && !button.closest("dialog")) button.blur();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("click", onClick);
    };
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
    forgetMix(track.id);
    forgetPractice(track.id);
    if (currentId === track.id) setCurrentId(undefined);
  };

  const pick = () => picker.current?.click();
  const isEmpty = tracks?.length === 0;
  const constraints =
    limits &&
    `WAV, MP3 o FLAC. Hasta ${formatSize(limits.max_upload_bytes)} y ${limits.max_duration_seconds / 60} minutos.`;

  return (
    <div className="flex min-h-dvh flex-col tall:lg:h-dvh">
      <header className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <span className="flex items-center gap-3">
          <Mark />
          <span className="text-2xl font-extrabold tracking-tight [font-stretch:125%]">Pistea</span>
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

      <main className="flex min-h-0 flex-1 flex-col gap-3 pb-3 sm:px-3 lg:flex-row">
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
              <div className="relative flex flex-1 flex-col items-start justify-center gap-6 overflow-hidden bg-panel px-4 py-12 sm:rounded-lg sm:px-8 lg:px-16">
                <div className="pointer-events-none absolute top-1/2 -right-16 hidden -translate-y-1/2 lg:block xl:right-20">
                  <Mark width={460} />
                </div>
                <h1 className="wide relative max-w-xl text-4xl leading-tight font-semibold text-balance sm:text-6xl">
                  Suelta aquí tu primera canción
                </h1>
                <button type="button" className="btn btn-primary" onClick={pick}>
                  <UploadIcon size={18} />
                  Elegir archivo
                </button>
                <p className="text-dim">{constraints}</p>
              </div>
            ) : (
              <div className="min-w-0 flex-none lg:flex-1 tall:lg:min-h-0">
                {current && player?.trackId === current.id ? (
                  player instanceof StemPlayer ? (
                    <Studio key={current.id} track={current}
                      player={player}
                      onSeparate={(stems) => separate(current, stems)}
                    />
                  ) : (
                    <Original
                      key={current.id}
                      track={current}
                      player={player}
                      onSeparate={(stems) => separate(current, stems)}
                      error={separateError}
                      offline={offline}
                    />
                  )
                ) : (
                  tracks &&
                  !current && (
                    <p className="grid h-full min-h-64 place-items-center bg-panel text-dim sm:rounded-lg">
                      Elige una canción de tu biblioteca.
                    </p>
                  )
                )}
              </div>
            )}

            {(uploads.length > 0 || !isEmpty) && (
              <aside
                aria-label="Biblioteca"
                className="min-h-0 bg-panel p-2 pt-4 sm:rounded-lg lg:order-first lg:w-80 lg:flex-none tall:lg:overflow-y-auto"
              >
                <h2 className="mb-2 px-3 text-lg font-semibold">
                  {isEmpty ? "Cargas" : "Biblioteca"}
                </h2>
                <UploadList uploads={uploads} onDismiss={dismiss} onRetry={retry} />
                {tracks && (
                  <Library
                    tracks={tracks}
                    currentId={currentId}
                    playing={player?.playing ?? false}
                    onSelect={select}
                    onDelete={setDeleting}
                  />
                )}
              </aside>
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
