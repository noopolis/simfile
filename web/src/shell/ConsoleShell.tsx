import React, { useCallback, useEffect, useState, type ReactNode } from "react";

import { Wordmark } from "../viewer/Wordmark.js";
import { Icon } from "./icons.js";

const narrowQuery = "(max-width: 900px)";

const isNarrow = (): boolean =>
  typeof window !== "undefined" && window.matchMedia?.(narrowQuery).matches === true;

/** Navigation starts open on wide screens and closed (a drawer) on narrow ones. */
export const useConsoleNav = (): {
  closeOnNarrow: () => void;
  navOpen: boolean;
  setNavOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  toggleNav: () => void;
} => {
  const [navOpen, setNavOpen] = useState(() => !isNarrow());
  useEffect(() => {
    const media = window.matchMedia?.(narrowQuery);
    if (!media) return;
    const sync = () => setNavOpen(!media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const toggleNav = useCallback(() => setNavOpen((open) => !open), []);
  const closeOnNarrow = useCallback(() => {
    if (isNarrow()) setNavOpen(false);
  }, []);
  return { closeOnNarrow, navOpen, setNavOpen, toggleNav };
};

export interface ConsoleTopbarProps {
  readonly actions?: ReactNode;
  readonly detailsOpen?: boolean;
  readonly kicker?: ReactNode;
  /** Animate the brand mark: the simulation is playing or live. */
  readonly markRunning?: boolean;
  readonly navOpen?: boolean;
  readonly onToggleDetails?: () => void;
  readonly onToggleNav?: () => void;
  readonly status?: { readonly label: string; readonly live?: boolean };
  readonly subtitle?: string;
  readonly title: ReactNode;
}

export function ConsoleTopbar({
  actions,
  detailsOpen = false,
  kicker,
  markRunning = false,
  navOpen = false,
  onToggleDetails,
  onToggleNav,
  status,
  subtitle,
  title,
}: ConsoleTopbarProps) {
  return (
    <header className="console-topbar">
      <div className="console-topbar-left">
        {onToggleNav ? (
          <button
            aria-expanded={navOpen}
            aria-label="Toggle navigation"
            className="icon-button console-nav-toggle"
            onClick={onToggleNav}
            title="Toggle navigation"
            type="button"
          >
            <Icon name="sidebar" />
          </button>
        ) : null}
        <Wordmark running={markRunning} />
        <span aria-hidden="true" className="console-divider">/</span>
        <div className="console-title-group">
          <h1 className="console-title">{title}</h1>
          {kicker ? <span className="console-kicker">{kicker}</span> : null}
          {subtitle ? <p className="console-subtitle" title={subtitle}>{subtitle}</p> : null}
        </div>
      </div>
      <div className="console-actions">
        {status ? (
          <span className={status.live ? "console-status is-live" : "console-status"}>
            <Icon name={status.live ? "live" : "clock"} />
            {status.label}
          </span>
        ) : null}
        {actions}
        {onToggleDetails ? (
          <button
            aria-expanded={detailsOpen}
            aria-label="Details"
            className="quiet-button"
            onClick={onToggleDetails}
            title="Toggle details"
            type="button"
          >
            <Icon name="details" />
            <span className="button-label">Details</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}

/**
 * The console frame shared by every mode: topbar, optional navigation
 * (a drawer on narrow screens), the dominant stage, a floating details
 * panel and one playback footer.
 */
export function ConsoleShell({
  className = "",
  details,
  footer,
  nav,
  navOpen,
  onCloseNav,
  stage,
  topbar,
}: {
  className?: string;
  details?: ReactNode;
  footer?: ReactNode;
  nav?: ReactNode;
  navOpen: boolean;
  onCloseNav: () => void;
  stage: ReactNode;
  topbar: ReactNode;
}) {
  const classes = [
    "console",
    className,
    nav && navOpen ? "nav-open" : "nav-collapsed",
    footer ? "" : "no-footer",
  ].filter(Boolean).join(" ");
  return (
    <main className={classes}>
      {topbar}
      <div className="console-workspace">
        {nav ? (
          <>
            <button aria-label="Close navigation" className="console-scrim" onClick={onCloseNav} tabIndex={-1} type="button" />
            <nav aria-label="Library" className="console-nav">{nav}</nav>
          </>
        ) : null}
        <section className="console-main">
          {stage}
          {details}
        </section>
      </div>
      {footer}
    </main>
  );
}
