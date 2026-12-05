import React, { useMemo, useState } from "react";

import { Icon } from "./icons.js";
import { filterLibrary, type LibraryGroup } from "./libraryFilter.js";

/** Compact, searchable library rows with group labels, the console's one navigation. */
export function LibraryNav({
  count,
  emptyLabel = "Nothing matches.",
  footer,
  groups,
  heading,
  onOpenFile,
  onSelect,
  openFileLabel = "Open file",
  openingFile = false,
  searchLabel,
  selectedId,
}: {
  count?: number;
  emptyLabel?: string;
  footer?: { readonly onClick?: () => void; readonly summary: string; readonly title: string };
  groups: readonly LibraryGroup[];
  heading: string;
  onOpenFile?: () => void;
  onSelect: (id: string) => void;
  openFileLabel?: string;
  openingFile?: boolean;
  searchLabel: string;
  selectedId?: string;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => filterLibrary(groups, query), [groups, query]);
  const total = count ?? groups.reduce((sum, group) => sum + group.rows.length, 0);

  return (
    <>
      <div className="rail-heading">
        <span>{heading} <span className="rail-count">{total}</span></span>
      </div>
      <div className="library-tools">
        {onOpenFile ? (
          <button className="quiet-button open-file" disabled={openingFile} onClick={onOpenFile} type="button">
            <Icon name="folder" />
            {openingFile ? "Opening…" : openFileLabel}
            <span aria-hidden="true" className="open-plus">+</span>
          </button>
        ) : null}
        <label className="library-search">
          <Icon name="search" />
          <input
            aria-label={searchLabel}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchLabel}
            type="search"
            value={query}
          />
        </label>
      </div>
      <div className="library-list">
        {visible.map((group) => (
          <section aria-label={group.label} key={group.id}>
            <p className="library-group-label">{group.label}</p>
            {group.rows.map((row) => (
              <button
                aria-current={row.id === selectedId ? "page" : undefined}
                className="library-row"
                key={row.id}
                onClick={() => onSelect(row.id)}
                title={row.subtitle ? `${row.title} · ${row.subtitle}` : row.title}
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
          </section>
        ))}
        {visible.length === 0 ? <p className="library-empty">{emptyLabel}</p> : null}
      </div>
      {footer ? (
        <button className="recording-link" onClick={footer.onClick} type="button">
          <Icon name="document" />
          <span>{footer.title}<small>{footer.summary}</small></span>
          <span aria-hidden="true">↗</span>
        </button>
      ) : null}
    </>
  );
}
