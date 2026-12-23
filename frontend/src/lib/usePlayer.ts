import { useCallback, useEffect, useRef, useState } from "react";
import { getPlaybackUrl, getWaveform, type Track, type WaveformData } from "./api";

const VOLUME_KEY = "stemlab.volume";

function storedVolume(): number {
  const value = Number.parseFloat(localStorage.getItem(VOLUME_KEY) ?? "");
  return value >= 0 && value <= 1 ? value : 1;
}

export function usePlayer() {
  const [audio] = useState(() => {
    const element = new Audio();
    element.preload = "metadata";
    element.volume = storedVolume();
    return element;
  });
  const [track, setTrack] = useState<Track | null>(null);
  const [waveform, setWaveform] = useState<WaveformData | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolumeState] = useState(audio.volume);

  const current = useRef<string | null>(null);
  const renewed = useRef(false);

  const play = useCallback(() => {
    audio.play().catch((reason: DOMException) => {
      // AbortError: se cambió de canción. Los fallos de red llegan por el evento "error".
      if (reason.name === "NotAllowedError") setError("Pulsa reproducir para iniciar el audio.");
    });
  }, [audio]);

  const load = useCallback(
    async (next: Track, autoplay: boolean) => {
      current.current = next.id;
      renewed.current = false;
      audio.pause();
      audio.removeAttribute("src");
      setTrack(next);
      setWaveform(null);
      setError(null);
      try {
        const [url, wave] = await Promise.all([getPlaybackUrl(next.id), getWaveform(next.id)]);
        if (current.current !== next.id) return;
        setWaveform(wave);
        audio.src = url;
        if (autoplay) play();
      } catch (reason) {
        if (current.current === next.id) setError((reason as Error).message);
      }
    },
    [audio, play],
  );

  const clear = useCallback(() => {
    current.current = null;
    audio.pause();
    audio.removeAttribute("src");
    setTrack(null);
    setWaveform(null);
    setError(null);
  }, [audio]);

  const toggle = useCallback(() => {
    if (!current.current) return;
    if (!audio.getAttribute("src") || audio.error) {
      if (track) void load(track, true);
    } else if (audio.paused) play();
    else audio.pause();
  }, [audio, load, play, track]);

  const seek = useCallback(
    (seconds: number) => {
      if (Number.isFinite(audio.duration))
        audio.currentTime = Math.min(Math.max(0, seconds), audio.duration);
    },
    [audio],
  );

  const setVolume = useCallback(
    (value: number) => {
      audio.volume = value;
      setVolumeState(value);
      localStorage.setItem(VOLUME_KEY, String(value));
    },
    [audio],
  );

  useEffect(() => {
    const onPlay = () => {
      setPlaying(true);
      setError(null);
    };
    const onPause = () => setPlaying(false);
    const onPlaying = () => {
      renewed.current = false;
    };
    const onError = async () => {
      const id = current.current;
      if (!id || !audio.getAttribute("src")) return;
      if (renewed.current) {
        setPlaying(false);
        setError("No se pudo reproducir la canción en este navegador.");
        return;
      }
      // Lo habitual es que la URL temporal haya caducado: pide otra y continúa donde iba.
      renewed.current = true;
      const position = audio.currentTime;
      const resume = !audio.paused;
      try {
        const url = await getPlaybackUrl(id);
        if (current.current !== id) return;
        audio.src = url;
        audio.currentTime = position;
        if (resume) play();
      } catch (reason) {
        setPlaying(false);
        setError((reason as Error).message);
      }
    };
    audio.addEventListener("play", onPlay);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onPause);
    audio.addEventListener("error", onError);
    return () => {
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onPause);
      audio.removeEventListener("error", onError);
    };
  }, [audio, play]);

  return { audio, track, waveform, playing, error, volume, load, clear, toggle, seek, setVolume };
}

export type Player = ReturnType<typeof usePlayer>;

/** Posición de reproducción a la frecuencia de la pantalla; solo repinta a quien la usa. */
export function usePosition(audio: HTMLAudioElement): number {
  const [position, setPosition] = useState(audio.currentTime);
  useEffect(() => {
    let frame = 0;
    const update = () => setPosition(audio.currentTime);
    const loop = () => {
      update();
      frame = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      loop();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      update();
    };
    const events = ["seeking", "seeked", "emptied", "loadedmetadata"] as const;
    for (const name of events) audio.addEventListener(name, update);
    audio.addEventListener("play", start);
    audio.addEventListener("pause", stop);
    if (!audio.paused) start();
    return () => {
      cancelAnimationFrame(frame);
      for (const name of events) audio.removeEventListener(name, update);
      audio.removeEventListener("play", start);
      audio.removeEventListener("pause", stop);
    };
  }, [audio]);
  return position;
}
