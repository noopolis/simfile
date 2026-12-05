import type { ReactNode } from "react";

export interface LibraryRow {
  readonly id: string;
  /** A short glyph or mark shown before the row; defaults to a dot. */
  readonly mark?: ReactNode;
  readonly meta?: ReactNode;
  /** Extra text the search matches without showing it. */
  readonly search?: string;
  readonly subtitle?: string;
  readonly title: string;
}

export interface LibraryGroup {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly LibraryRow[];
}

/** Rows whose title, subtitle or search text contain every word of the query. */
export const filterLibrary = (groups: readonly LibraryGroup[], query: string): LibraryGroup[] => {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => {
        const haystack = `${row.title} ${row.subtitle ?? ""} ${row.search ?? ""} ${group.label}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      }),
    }))
    .filter((group) => group.rows.length > 0);
};
