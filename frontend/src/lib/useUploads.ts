import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type Limits, type Track, uploadTrack } from "./api";
import { checkFile } from "./format";

export interface Upload {
  id: number;
  file: File;
  state: "queued" | "sending" | "analyzing" | "failed";
  sent: number;
  error?: string;
  retryable?: boolean;
}

const MAX_PARALLEL = 2;
let nextId = 1;

export function useUploads(limits: Limits | null, onReady: (track: Track) => void) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const running = useRef(new Map<number, AbortController>());

  const patch = useCallback((id: number, changes: Partial<Upload>) => {
    setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...changes } : u)));
  }, []);

  const add = useCallback(
    (files: File[]) => {
      if (!limits) return;
      const added = files.map((file): Upload => {
        const error = checkFile(file, limits);
        return error
          ? { id: nextId++, file, state: "failed", sent: 0, error }
          : { id: nextId++, file, state: "queued", sent: 0 };
      });
      setUploads((all) => [...all, ...added]);
    },
    [limits],
  );

  const dismiss = useCallback((id: number) => {
    running.current.get(id)?.abort();
    setUploads((all) => all.filter((u) => u.id !== id));
  }, []);

  const retry = useCallback(
    (id: number) => patch(id, { state: "queued", sent: 0, error: undefined }),
    [patch],
  );

  useEffect(() => {
    for (const { id, file } of uploads.filter((u) => u.state === "queued")) {
      if (running.current.size >= MAX_PARALLEL) break;
      if (running.current.has(id)) continue;
      const controller = new AbortController();
      running.current.set(id, controller);
      patch(id, { state: "sending" });
      uploadTrack(file, controller.signal, (sent) =>
        patch(id, { sent, state: sent >= file.size ? "analyzing" : "sending" }),
      )
        .then((track) => {
          running.current.delete(id);
          setUploads((all) => all.filter((u) => u.id !== id));
          onReady(track);
        })
        .catch((error: Error) => {
          running.current.delete(id);
          // Si se canceló ya no está en la lista; el cambio solo reactiva la cola.
          patch(id, { state: "failed", error: error.message, retryable: !(error instanceof ApiError) || error.retryable });
        });
    }
  }, [uploads, patch, onReady]);

  const busy = uploads.some((u) => u.state !== "failed");
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return { uploads, add, dismiss, retry };
}
