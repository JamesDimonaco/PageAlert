/** The logo from apps/web/app/icon.svg. `sweep` turns the hand, in degrees. */
export function RadarMark({ size, sweep = 0 }: { size: number; sweep?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
      <defs>
        <linearGradient id="mark" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#3b82f6" />
          <stop offset="1" stopColor="#2563eb" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="7" fill="url(#mark)" />
      <g transform="translate(4 4)" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <g transform={`rotate(${sweep} 12 12)`}>
          <path d="M19.07 4.93A10 10 0 0 0 6.99 3.34" />
          <path d="M4 6h.01" />
          <path d="M2.29 9.62A10 10 0 1 0 21.31 8.35" />
          <path d="M16.24 7.76A6 6 0 1 0 8.23 16.67" />
          <path d="M12 18h.01" />
          <path d="M17.99 11.66A6 6 0 0 1 15.77 16.67" />
          <path d="m13.41 10.59 5.66-5.66" />
        </g>
        <circle cx="12" cy="12" r="2" />
      </g>
    </svg>
  );
}
