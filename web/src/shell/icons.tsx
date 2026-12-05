import React from "react";

/** Line icons shared by the console chrome; 24px grid, stroked with currentColor. */
const paths = {
  chevron: <path d="m7 10 5 5 5-5" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  details: <><path d="M4 7h16M4 12h16M4 17h10" /><circle cx="16" cy="17" r="2" /></>,
  document: <path d="M14 3H5v18h14V8zm0 0v5h5M8 13h8M8 17h5" />,
  folder: <path d="M3 7V5h6l2 2h10v12H3zm0 4h18" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.1" /></>,
  jumpEnd: <path d="M19 5v14M6 5l8 7-8 7z" />,
  jumpStart: <path d="M5 5v14M18 5l-8 7 8 7z" />,
  live: <><circle cx="12" cy="12" r="3" /><path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" /></>,
  pause: <path d="M8 5h3v14H8zM15 5h3v14h-3z" />,
  play: <path d="m9 5 11 7-11 7z" />,
  replay: <><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4h4" /></>,
  search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  speed: <><path d="M4 17a9 9 0 1 1 16 0M12 13l4-5" /><circle cx="12" cy="13" r="1.5" /></>,
  stepBack: <path d="M7 5v14M18 6l-8 6 8 6z" />,
  stepForward: <path d="M17 5v14M6 6l8 6-8 6z" />,
} as const;

export type IconName = keyof typeof paths;

export function Icon({ className, name }: { className?: string; name: IconName }) {
  return (
    <svg aria-hidden="true" className={className ? `icon ${className}` : "icon"} viewBox="0 0 24 24">
      {paths[name]}
    </svg>
  );
}
