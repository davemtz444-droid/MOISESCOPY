import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { OriginalPlayer, type Player } from "./player";
import { StemPlayer } from "./stemPlayer";

const idle = { subscribe: () => () => {}, version: 0 };

/** Reproductor de la canción elegida: los stems si está separada; si no, el original. */
export function usePlayer(trackId: string | undefined, separated: boolean) {
  const [player, setPlayer] = useState<OriginalPlayer | StemPlayer | null>(null);
  const autoplay = useRef(false);
  const previous = useRef<{ trackId: string; position: number; playing: boolean } | null>(null);

  useEffect(() => {
    if (!trackId) return setPlayer(null);
    // Al terminar la separación de la canción que suena, continúa en el mismo punto.
    const last = previous.current?.trackId === trackId ? previous.current : null;
    const next = separated
      ? new StemPlayer(trackId, last?.position)
      : new OriginalPlayer(trackId);
    if (autoplay.current || last?.playing) next.play();
    autoplay.current = false;
    setPlayer(next);
    return () => {
      previous.current = { trackId, position: next.position, playing: next.playing };
      next.dispose();
    };
  }, [trackId, separated]);

  const source = player ?? idle;
  useSyncExternalStore(source.subscribe, () => source.version);
  return { player, autoplay };
}

/** Posición a la frecuencia de la pantalla; solo repinta a quien la usa. */
export function usePosition(player: Player): number {
  const [position, setPosition] = useState(player.position);
  const { playing, version } = player;
  useEffect(() => {
    setPosition(player.position);
    if (!playing) return;
    let frame = requestAnimationFrame(function loop() {
      setPosition(player.position);
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
    // `version` cambia también con los saltos en pausa.
  }, [player, playing, version]);
  return position;
}
