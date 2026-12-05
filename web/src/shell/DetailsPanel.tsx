import React, { type ReactNode } from "react";

/** The floating details panel: one at a time, over the stage, never a second sidebar. */
export function DetailsPanel({
  children,
  label,
  onClose,
  title,
}: {
  children: ReactNode;
  label: string;
  onClose: () => void;
  title: string;
}) {
  return (
    <aside aria-label={label} className="details-panel">
      <div className="details-heading">
        <span>{title}</span>
        <button aria-label={`Close ${title.toLowerCase()}`} className="icon-button" onClick={onClose} type="button">×</button>
      </div>
      {children}
    </aside>
  );
}

export function DetailSection({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section className="detail-section">
      <p className="section-label">{label}</p>
      {children}
    </section>
  );
}

export function DetailList({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="detail-list">
      {rows.map(([term, value]) => (
        <div className="detail-row" key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
