/** Cuatro pistas, una por stem. */
export function Mark({ width = 24 }: { width?: number }) {
  return (
    <svg viewBox="0 0 16 14" width={width} height={(width * 14) / 16} aria-hidden>
      <rect width="11" height="2.6" fill="var(--color-vocals)" />
      <rect y="3.8" width="16" height="2.6" fill="var(--color-drums)" />
      <rect y="7.6" width="8" height="2.6" fill="var(--color-bass)" />
      <rect y="11.4" width="13" height="2.6" fill="var(--color-other)" />
    </svg>
  );
}
