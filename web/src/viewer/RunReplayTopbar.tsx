import React from "react";

import type { RunMeta } from "./RunMetaPanels.js";

export function RunReplayTopbar({
  chartsOpen = false,
  detailsOpen,
  displayTitle,
  groupLabel,
  hasActiveRun,
  hasCharts = false,
  hasSidebar,
  onSelectGroupBreadcrumb,
  onToggleCharts,
  onToggleDetails,
  onToggleSidebar,
  runId,
  runMeta,
  runMode,
  sealed,
  sidebarOpen,
  skippedFrames,
}: {
  chartsOpen?: boolean;
  detailsOpen: boolean;
  displayTitle: string;
  groupLabel?: string;
  hasActiveRun: boolean;
  hasCharts?: boolean;
  hasSidebar: boolean;
  onSelectGroupBreadcrumb?: () => void;
  onToggleCharts?: () => void;
  onToggleDetails: () => void;
  onToggleSidebar: () => void;
  runId: string;
  runMeta: RunMeta | null;
  runMode: "run-replay" | "run-live" | "workspace";
  sealed: boolean;
  sidebarOpen: boolean;
  skippedFrames: number;
}) {
  return (
    <header className="topbar">
      <div className="topbar-title">
        {hasSidebar ? (
          <button
            aria-expanded={sidebarOpen}
            aria-label="Toggle simfiles sidebar"
            className="topbar-sidebar-toggle"
            onClick={onToggleSidebar}
            title="Toggle sidebar"
            type="button"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
        ) : null}
        <span className="sigil">▦</span>
        <span className="brand">SIMFILE</span>
        {groupLabel ? (
          <>
            <span aria-hidden="true" className="topbar-divider">/</span>
            {hasActiveRun && onSelectGroupBreadcrumb ? (
              <button
                className="topbar-breadcrumb-btn"
                onClick={onSelectGroupBreadcrumb}
                title={`Back to ${groupLabel} runs`}
                type="button"
              >
                {groupLabel}
              </button>
            ) : (
              <span className="run-name">{groupLabel}</span>
            )}
          </>
        ) : null}
        {hasActiveRun ? (
          <>
            <span aria-hidden="true" className="topbar-divider">/</span>
            <span className="run-name" title={runId}>{displayTitle}</span>
          </>
        ) : null}
        {runMode === "run-live" ? <span className="version">live</span> : null}
      </div>
      <div className="topbar-actions">
        {sealed ? <span className="run-live-sealed">sealed</span> : null}
        {runMode === "run-live" && skippedFrames > 0 ? (
          <span className="run-skipped-frames">skipped {skippedFrames}</span>
        ) : null}
        {hasActiveRun && hasCharts && onToggleCharts ? (
          <button
            aria-expanded={chartsOpen}
            aria-label="Toggle charts sidebar"
            className={`topbar-details-btn${chartsOpen ? " is-active" : ""}`}
            onClick={onToggleCharts}
            type="button"
          >
            Charts
          </button>
        ) : null}
        {hasActiveRun && runMeta ? (
          <button
            aria-expanded={detailsOpen}
            aria-label="Toggle run details"
            className={`topbar-details-btn${detailsOpen ? " is-active" : ""}`}
            onClick={onToggleDetails}
            type="button"
          >
            Details
          </button>
        ) : null}
      </div>
    </header>
  );
}
