import { ConsoleTopbar } from "../shell/index.js";
import type { RunMeta } from "./RunMetaPanels.js";

export function RunReplayTopbar({
  chartsOpen = false,
  detailsOpen,
  displayTitle,
  groupLabel,
  hasActiveRun,
  hasCharts = false,
  hasSidebar,
  playing = false,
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
  playing?: boolean;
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
  const live = runMode === "run-live" && !sealed;
  const title = groupLabel ? (
    <>
      {hasActiveRun && onSelectGroupBreadcrumb ? (
        <button onClick={onSelectGroupBreadcrumb} title={`Back to ${groupLabel} runs`} type="button">{groupLabel}</button>
      ) : groupLabel}
      {hasActiveRun ? <><span aria-hidden="true" className="crumb-sep">/</span><span title={runId}>{displayTitle}</span></> : null}
    </>
  ) : <span title={runId}>{hasActiveRun ? displayTitle : "Simfile"}</span>;
  const kicker = runMeta?.meta?.description ?? (hasActiveRun && runId !== displayTitle ? runId : undefined);
  return (
    <ConsoleTopbar
      actions={(
        <>
          {sealed ? <span className="console-status">sealed</span> : null}
          {runMode === "run-live" && skippedFrames > 0 ? <span className="console-status">skipped {skippedFrames}</span> : null}
          {hasActiveRun && hasCharts && onToggleCharts ? (
            <button aria-expanded={chartsOpen} aria-label="Toggle charts" className="quiet-button" onClick={onToggleCharts} type="button">
              <svg aria-hidden="true" className="icon" viewBox="0 0 24 24"><path d="M4 19h16M7 15l4-5 3 3 5-7" /></svg>
              <span className="button-label">Charts</span>
            </button>
          ) : null}
        </>
      )}
      detailsOpen={detailsOpen}
      {...(kicker ? { kicker } : {})}
      markRunning={playing || live}
      navOpen={sidebarOpen}
      {...(hasActiveRun && runMeta ? { onToggleDetails } : {})}
      {...(hasSidebar ? { onToggleNav: onToggleSidebar } : {})}
      status={{ label: live ? "Live run" : "Recorded replay", live }}
      title={title}
    />
  );
}
