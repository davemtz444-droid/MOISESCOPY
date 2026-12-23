interface StemStyle {
  label: string;
  color: string;
}

const STYLES: Record<string, StemStyle> = {
  vocals: { label: "Voz", color: "--color-vocals" },
  drums: { label: "Batería", color: "--color-drums" },
  bass: { label: "Bajo", color: "--color-bass" },
  other: { label: "Otros", color: "--color-other" },
};
const ORDER = Object.keys(STYLES);

/** Un modelo futuro puede traer stems que la interfaz aún no conoce. */
export const stemStyle = (name: string): StemStyle =>
  STYLES[name] ?? { label: name, color: "--color-ink" };

export function orderStems<T extends { name: string }>(stems: T[]): T[] {
  const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
  return [...stems].sort((a, b) => rank(a.name) - rank(b.name));
}
