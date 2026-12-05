import React from "react";

// The Simfile mark, inline so it can animate. The static mark is the same drawing as
// website/public/brand/simfile-mark.svg (the favicon source); keep them in step.
const stems = [
  { id: "n", x: 15, y: 8, w: 2, h: 3 },
  { id: "e", x: 21, y: 15, w: 2, h: 2 },
  { id: "s", x: 15, y: 21, w: 2, h: 3 },
  { id: "w", x: 9, y: 15, w: 2, h: 2 },
] as const;

// Where each dot starts: the inner end of its stem, stepping outward from there.
const dots = [["n", 15, 9], ["e", 21, 15], ["s", 15, 21], ["w", 9, 15]] as const;

export interface SeedMarkProps {
  /** Animate as a running simulation; still when false. */
  readonly running?: boolean;
  /** Rendered size in px. */
  readonly size?: number;
}

export function SeedMark({ running = false, size = 16 }: SeedMarkProps) {
  return (
    <svg
      aria-hidden="true"
      className={running ? "seed-mark is-running" : "seed-mark"}
      height={size}
      shapeRendering="crispEdges"
      viewBox="0 0 32 32"
      width={size}
    >
      <path d="M4 5H10V8H7V24H10V27H4ZM28 5H22V8H25V24H22V27H28Z" fill="#f2f2f4" />
      {stems.map(({ id, ...box }) => (
        <g key={id}>
          <rect {...box} className={`sm-stem sm-${id}`} fill="#7c5cff" />
          <rect {...box} className={`sm-flash sm-${id}`} fill="#f2f2f4" />
        </g>
      ))}
      {dots.map(([id, x, y]) => (
        <rect className={`sm-dot sm-${id}`} fill="#f2f2f4" height={2} key={id} width={2} x={x} y={y} />
      ))}
      <rect className="sm-seed" fill="#7c5cff" height="6" width="6" x="13" y="13" />
      <rect className="sm-pulse" fill="#f2f2f4" height="6" width="6" x="13" y="13" />
    </svg>
  );
}
