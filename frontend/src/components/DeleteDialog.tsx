import { useEffect, useRef, useState } from "react";
import type { Track } from "../lib/api";

interface Props {
  track: Track;
  onConfirm: (track: Track) => Promise<void>;
  onClose: () => void;
}

export function DeleteDialog({ track, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(track);
      onClose();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-labelledby="delete-title"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl bg-panel p-6 text-ink backdrop:bg-black/60"
    >
      <h2 id="delete-title" className="text-lg font-semibold">
        ¿Eliminar «{track.title}»?
      </h2>
      <p className="mt-2 text-dim">El archivo se borra del servidor y no se puede recuperar.</p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Conservar
        </button>
        <button type="button" className="btn btn-primary" onClick={confirm} disabled={busy}>
          {busy ? "Eliminando…" : "Eliminar"}
        </button>
      </div>
    </dialog>
  );
}
