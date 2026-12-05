import React, { useEffect, useMemo, useRef, useState } from "react";

import { Icon, filterLibrary, type LibraryGroup } from "../shell/index.js";

/**
 * Compact entry points to the world's places, agents and signals: one chip
 * per group that opens a searchable popover. Picking a row selects it and
 * focuses the map; details open in the floating panel.
 */
export function WorldIndexChips({
  groups,
  onPick,
  selectedId,
}: {
  groups: readonly LibraryGroup[];
  onPick: (id: string) => void;
  selectedId?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const open = groups.find((group) => group.id === openId);
  const rows = useMemo(() => (open ? filterLibrary([open], query)[0]?.rows ?? [] : []), [open, query]);

  useEffect(() => {
    if (openId === null) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !rootRef.current?.contains(event.target as Node)) {
        setOpenId(null);
      }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [openId]);

  if (groups.length === 0) return null;
  return (
    <div className="index-chips" ref={rootRef}>
      <div className="hud-cluster" role="group" aria-label="World index">
        {groups.map((group) => (
          <button
            aria-expanded={group.id === openId}
            className="hud-pill"
            key={group.id}
            onClick={() => {
              setQuery("");
              setOpenId((current) => (current === group.id ? null : group.id));
            }}
            type="button"
          >
            {group.label}
            <b className="index-count">{group.rows.length}</b>
          </button>
        ))}
      </div>
      {open ? (
        <div className="index-popover" role="dialog" aria-label={`${open.label} index`}>
          <label className="library-search">
            <Icon name="search" />
            <input
              aria-label={`Search ${open.label.toLowerCase()}`}
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${open.label.toLowerCase()}`}
              type="search"
              value={query}
            />
          </label>
          <div className="index-rows">
            {rows.map((row) => (
              <button
                aria-current={row.id === selectedId ? "page" : undefined}
                className="library-row"
                key={row.id}
                onClick={() => {
                  onPick(row.id);
                  setOpenId(null);
                }}
                type="button"
              >
                <span aria-hidden="true" className="library-mark">{row.mark ?? "·"}</span>
                <span className="library-copy">
                  <strong>{row.title}</strong>
                  {row.subtitle ? <small>{row.subtitle}</small> : null}
                </span>
                {row.meta !== undefined ? <span className="library-meta">{row.meta}</span> : null}
              </button>
            ))}
            {rows.length === 0 ? <p className="library-empty">Nothing matches.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
