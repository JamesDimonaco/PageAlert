const STICKS = [
  { x: 22, y: 0 },
  { x: 0, y: 22 },
];

/** Two unbranded sticks of memory. */
export function MemoryKit({ width }: { width: number }) {
  return (
    <svg width={width} viewBox="0 0 382 112" fill="none">
      <defs>
        <linearGradient id="spreader" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a5265" />
          <stop offset="0.5" stopColor="#2c3240" />
          <stop offset="1" stopColor="#1b1f29" />
        </linearGradient>
      </defs>
      {STICKS.map(({ x, y }) => (
        <g key={y} transform={`translate(${x} ${y})`}>
          <rect x="4" y="58" width="352" height="30" fill="#1f4d3d" />
          {Array.from({ length: 52 }, (_, i) => (i === 27 ? null : <rect key={i} x={10 + i * 6.6} y="76" width="4" height="12" fill="#d9b45b" />))}
          <path d="M0 14 12 2h110l10 8h96l10-8h110l12 12v56H0z" fill="url(#spreader)" stroke="#8c97b0" strokeOpacity="0.6" strokeWidth="1.5" />
          <path d="M28 24h120l12 12h40l12-12h120M28 52h304" stroke="#0f1219" strokeWidth="3" strokeLinejoin="round" />
        </g>
      ))}
    </svg>
  );
}
