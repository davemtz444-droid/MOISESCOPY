import { FileArchive, FileAudio, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { requestArchive, requestMix, type Track } from "../lib/api";
import { formatSize } from "../lib/format";
import { exportSettings, type Mix } from "../lib/mixer";

interface Props {
  track: Track;
  mix: Mix;
  /** Se está oyendo con otro tono o velocidad. */
  altered: boolean;
  onClose: () => void;
}

/** WAV estéreo de 24 bits a 44,1 kHz. */
const BYTES_PER_SECOND = 44100 * 6;

export function ExportDialog({ track, mix, altered, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState<"mix" | "zip" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settings = exportSettings(mix);
  const silent = Object.keys(settings.channels).length === 0;
  const stemCount = track.separation?.stems.length ?? 0;
  const size = (track.audio?.duration_seconds ?? 0) * BYTES_PER_SECOND;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const run = async (kind: "mix" | "zip") => {
    setBusy(kind);
    setNotice(null);
    setError(null);
    try {
      if (kind === "zip") {
        window.location.assign(await requestArchive(track.id));
        setNotice("Descarga iniciada.");
      } else {
        const { url, attenuationDb } = await requestMix(track.id, settings);
        window.location.assign(url);
        setNotice(
          attenuationDb > 0
            ? `Descarga iniciada. La mezcla saturaba, así que se bajó ${attenuationDb.toLocaleString("es")} dB.`
            : "Descarga iniciada.",
        );
      }
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-labelledby="export-title"
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl bg-panel p-6 text-ink backdrop:bg-black/60"
    >
      <h2 id="export-title" className="text-lg font-semibold">
        Exportar
      </h2>
      <div className="mt-4 flex flex-col gap-2">
        <Option
          icon={FileAudio}
          title="Descargar mi mezcla"
          detail={
            silent
              ? "Ahora mismo no suena ningún canal."
              : altered
                ? `Un WAV con tus faders, en el tono y la velocidad originales, ${formatSize(size)}`
                : `Un WAV igual que suena en la consola, ${formatSize(size)}`
          }
          busy={busy === "mix"}
          disabled={busy !== null || silent}
          onClick={() => run("mix")}
        />
        <Option
          icon={FileArchive}
          title="Descargar todas las pistas"
          detail={`Un ZIP con ${stemCount} WAV sin tus ajustes, ${formatSize(size * stemCount)}`}
          busy={busy === "zip"}
          disabled={busy !== null}
          onClick={() => run("zip")}
        />
      </div>
      <p
        role={error ? "alert" : "status"}
        className={`mt-4 min-h-5 text-sm ${error ? "text-alert" : "text-dim"}`}
      >
        {error ?? notice}
      </p>
      <div className="mt-3 flex justify-end">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </dialog>
  );
}

function Option({
  icon: Icon,
  title,
  detail,
  busy,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  detail: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-18 items-center gap-4 rounded-lg bg-raised px-4 py-3 text-left transition-colors not-disabled:hover:bg-line disabled:opacity-60"
    >
      <Icon size={22} className="flex-none" aria-hidden />
      <span className="min-w-0">
        <span className="block font-medium">{busy ? "Preparando la descarga" : title}</span>
        <span className="block text-sm text-dim">{detail}</span>
      </span>
    </button>
  );
}
