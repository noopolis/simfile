import React, { useEffect, useRef, useState } from "react";

import { Icon } from "./icons.js";

export const consoleSpeeds = [0.5, 1, 2, 4, 8, 16, 32, 64, 128] as const;

const formatSpeed = (speed: number): string => `${speed}×`;

/** The footer speed toggle and its popover grid, 0.5x through 128x. */
export function SpeedMenu({
  disabled = false,
  onChange,
  speeds = consoleSpeeds,
  value,
}: {
  disabled?: boolean;
  onChange: (speed: number) => void;
  speeds?: readonly number[];
  value: number;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className="speed-control" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Playback speed"
        className="speed-toggle"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <Icon className="speed-icon" name="speed" />
        <span className="speed-value">{formatSpeed(value)}</span>
        <Icon className="chevron-icon" name="chevron" />
      </button>
      {open ? (
        <div aria-label="Playback speed options" className="speed-menu" role="menu">
          <p className="speed-menu-title">Playback speed</p>
          <div className="speed-options">
            {speeds.map((speed) => (
              <button
                aria-checked={speed === value}
                key={speed}
                onClick={() => {
                  onChange(speed);
                  setOpen(false);
                }}
                role="menuitemradio"
                type="button"
              >
                {formatSpeed(speed)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
