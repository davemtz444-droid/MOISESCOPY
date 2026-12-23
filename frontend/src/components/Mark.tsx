/** Una P hecha con pistas. */
export function Mark({ width = 24 }: { width?: number }) {
  return (
    <svg viewBox="0 0 16 19" width={width} height={(width * 19) / 16} aria-hidden>
      <rect width="13" height="3" rx="1.5" fill="var(--color-vocals)" />
      <rect y="4" width="4" height="3" rx="1.5" fill="var(--color-drums)" />
      <rect x="10" y="4" width="6" height="3" rx="1.5" fill="var(--color-drums)" />
      <rect y="8" width="4" height="3" rx="1.5" fill="var(--color-piano)" />
      <rect x="10" y="8" width="6" height="3" rx="1.5" fill="var(--color-piano)" />
      <rect y="12" width="13" height="3" rx="1.5" fill="var(--color-bass)" />
      <rect y="16" width="4" height="3" rx="1.5" fill="var(--color-other)" />
    </svg>
  );
}
