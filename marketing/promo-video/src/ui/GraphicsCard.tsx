const FANS = [76, 180, 284];
const BLADES = Array.from({ length: 9 }, (_, i) => i * 40);

/** An unbranded three-fan graphics card. `spin` is the fan angle in degrees. */
export function GraphicsCard({ width, spin }: { width: number; spin: number }) {
  return (
    <svg width={width} viewBox="0 0 368 190" fill="none">
      <defs>
        <linearGradient id="shroud" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a5265" />
          <stop offset="0.5" stopColor="#2c3240" />
          <stop offset="1" stopColor="#1b1f29" />
        </linearGradient>
        <linearGradient id="blade" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#727c93" />
          <stop offset="1" stopColor="#363d4c" />
        </linearGradient>
      </defs>
      {/* PCIe connector */}
      <rect x="66" y="160" width="136" height="16" fill="#1f4d3d" />
      {Array.from({ length: 21 }, (_, i) => (
        <rect key={i} x={70 + i * 6.2} y="166" width="3.6" height="10" fill="#d9b45b" />
      ))}
      {/* Bracket */}
      <path d="M4 10h12v172H9v-12H4z" fill="#aeb6c6" />
      {/* Shroud */}
      <path d="M16 26 28 14h118l12 8h44l12-8h134l12 12v122l-14 14H30l-14-14z" fill="url(#shroud)" />
      <path d="M28 15h118l12 8h44l12-8h134" stroke="#8c97b0" strokeOpacity="0.7" strokeWidth="1.5" />
      <path d="M125 26 134 88 125 150M243 26 234 88 243 150" stroke="#0f1219" strokeWidth="3" strokeLinejoin="round" />
      {FANS.map((cx) => (
        <g key={cx} transform={`translate(${cx} 88)`}>
          <circle r="53" fill="#0d1017" />
          <circle r="53" stroke="#5a647a" strokeOpacity="0.6" strokeWidth="1.5" />
          <g transform={`rotate(${spin})`}>
            {BLADES.map((angle) => (
              <path
                key={angle}
                d="M0-13C9-22 9-38 2-49 13-50 22-46 27-40 24-27 16-14 7-10z"
                fill="url(#blade)"
                transform={`rotate(${angle})`}
              />
            ))}
          </g>
          <circle r="15" fill="#2a303d" stroke="#6b7690" strokeWidth="1.5" />
        </g>
      ))}
    </svg>
  );
}
