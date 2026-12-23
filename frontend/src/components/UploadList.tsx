import { RotateCw, X } from "lucide-react";
import { formatSize } from "../lib/format";
import type { Upload } from "../lib/useUploads";

interface Props {
  uploads: Upload[];
  onDismiss: (id: number) => void;
  onRetry: (id: number) => void;
}

function statusText({ state, sent, file, error }: Upload): string {
  switch (state) {
    case "queued":
      return "En espera";
    case "sending":
      return `Subiendo ${formatSize(sent)} de ${formatSize(file.size)}`;
    case "analyzing":
      return "Analizando el audio";
    case "failed":
      return error ?? "No se pudo subir.";
  }
}

export function UploadList({ uploads, onDismiss, onRetry }: Props) {
  return (
    <ul aria-label="Cargas" className="mb-2">
      {uploads.map((upload) => {
        const failed = upload.state === "failed";
        const close = failed ? "Descartar" : "Cancelar";
        return (
          <li key={upload.id} className="flex min-h-16 items-center gap-2 py-2 pr-2 pl-4">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{upload.file.name}</p>
              <p
                role={failed ? "alert" : undefined}
                className={`text-sm tabular-nums ${failed ? "text-alert" : "text-dim"}`}
              >
                {statusText(upload)}
              </p>
              {!failed && (
                <progress
                  aria-label={`Progreso de ${upload.file.name}`}
                  max={upload.file.size}
                  value={upload.sent}
                  className="mt-1.5 block h-1 w-full appearance-none overflow-hidden rounded-full bg-raised [&::-moz-progress-bar]:bg-ink [&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-ink"
                />
              )}
            </div>
            {failed && upload.retryable && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => onRetry(upload.id)}
                aria-label={`Reintentar ${upload.file.name}`}
                title="Reintentar"
              >
                <RotateCw size={18} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={() => onDismiss(upload.id)}
              aria-label={`${close} ${upload.file.name}`}
              title={close}
            >
              <X size={18} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
