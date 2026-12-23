import { useEffect, useRef, useState } from "react";
import type { Track } from "../lib/api";
import { StemPicker } from "./StemPicker";

interface Props {
  track: Track;
  onSeparate: (stems: string[]) => Promise<string | null>;
  onClose: () => void;
}

/** Vuelve a separar una canción con otras pistas. */
export function StemsDialog({ track, onSeparate, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = track.separation?.requested ?? [];
  const [stems, setStems] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged =
    stems.length === current.length && stems.every((name) => current.includes(name));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-labelledby="stems-title"
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-xl bg-panel p-6 text-ink backdrop:bg-black/60"
    >
      <h2 id="stems-title" className="text-lg font-semibold">
        Cambiar pistas
      </h2>
      <p className="mt-1 mb-4 text-dim">
        La canción se separa de nuevo y reemplaza las pistas actuales.
      </p>
      <StemPicker value={stems} onChange={setStems} instruments={track.instruments} listening={track.listening} />
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancelar
        </button>
        <button
          type="button"
          className="btn btn-primary disabled:opacity-50"
          disabled={busy || unchanged || stems.length === 0}
          onClick={async () => {
            setBusy(true);
            // Si sale bien, la vista cambia sola a la de progreso.
            setError(await onSeparate(stems));
            setBusy(false);
          }}
        >
          Separar de nuevo
        </button>
      </div>
    </dialog>
  );
}
