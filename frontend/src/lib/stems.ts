interface StemStyle {
  label: string;
  color: string;
}

const STYLES: Record<string, StemStyle> = {
  vocals: { label: "Voz", color: "--color-vocals" },
  drums: { label: "Batería", color: "--color-drums" },
  bass: { label: "Bajo", color: "--color-bass" },
  guitar: { label: "Guitarra", color: "--color-guitar" },
  piano: { label: "Teclado", color: "--color-piano" },
  other: { label: "Resto", color: "--color-other" },
};
const ORDER = Object.keys(STYLES);

/** Lo no elegido va junto en esta pista. */
export const REST = "other";
export const CHOICES = ORDER.filter((name) => name !== REST);
export const DEFAULT_CHOICE = ["vocals", "drums", "bass"];

/** Un modelo futuro puede traer stems que la interfaz aún no conoce. */
export const stemStyle = (name: string): StemStyle =>
  STYLES[name] ?? { label: name, color: "--color-ink" };

export function orderStems<T extends { name: string }>(stems: T[]): T[] {
  const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
  return [...stems].sort((a, b) => rank(a.name) - rank(b.name));
}

/** Se reconocen, pero ningún modelo los entrega en su propia pista. */
const HEARD_ONLY: Record<string, string> = {
  accordion: "acordeón",
  organ: "órgano",
  synth: "sintetizador",
  banjo: "banjo",
  brass: "metales",
  sax: "saxofón",
  strings: "cuerdas",
  flute: "flauta",
  clarinet: "clarinete",
  harmonica: "armónica",
  marimba: "marimba",
  harp: "arpa",
};

const list = new Intl.ListFormat("es", { type: "conjunction" });

/** Reparte lo reconocido: lo que se puede pedir como pista y lo que solo se avisa. */
export function describeInstruments(found: string[]) {
  const rest = found.flatMap((name) => HEARD_ONLY[name] ?? []);
  return {
    choices: CHOICES.filter((name) => found.includes(name)),
    rest: rest.length ? list.format(rest) : undefined,
  };
}
