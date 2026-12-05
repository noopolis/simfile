import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  eventsForElement,
  focusAndOpenPortal,
  loadTimeline,
  membraneForRef,
  membraneForRepresentative,
  pause,
  setActivePanel,
  setCursor,
  setLoadError,
  setOpenPortals,
  useTimelineStore,
} from "../store/timeline.js";
import { applyDeepLink, parseDeepLink, startDeepLinkSync } from "../store/deepLink.js";
import { ScrubBar } from "../chrome/ScrubBar.js";
import { derivePlaybackCadence } from "../chrome/playbackCadence.js";
import { StorylinePortal } from "../portals/StorylinePortal.js";
import {
  DefaultRunStage,
  GenericMetricsStage,
  extractCausalVariableSamples,
} from "./DefaultRunStage.js";
import { actionLogUpToTick, buildActionLog, type ActionLog } from "./actionLog.js";
import { EntitiesSidebar } from "./EntitiesSidebar.js";
import { ChatPane } from "./ReplayPanes.js";
import { ReplayPrimaryPane } from "./ReplayPrimaryPane.js";
import { ProvenancePanel, type RunMeta } from "./RunMetaPanels.js";
import { RunReplayTopbar } from "./RunReplayTopbar.js";
import {
  SimfileRunsStage,
  WorkspaceNav,
  buildWorkspaceGroups,
  shortRunLabel,
  type WorkspaceCatalog,
} from "./WorkspaceNav.js";
import { seedSpreadEventIds, utteredEventIds } from "./spreadModel.js";
import { tickAtCursor } from "./variableModel.js";
import { buildViewerWorld, viewerSkins } from "./worldModel.js";
import { buildWorldMapRendererFrame } from "./worldMapRendererFrame.js";
import { selectWorldMapRenderer, worldMapPresentationTick } from "./worldMapRendererCatalog.js";
import { hasMeaningfulConversation, initialReplayPanel } from "./replayPanel.js";
import {
  fetchJson,
  fetchRecordedRun,
  fetchWorkspaceCatalog,
  readUrlRunParam,
  streamLiveRun,
  writeUrlRunParam,
} from "./runReplayLoader.js";
import type { ViewerContractTrace } from "./types.js";
import "../styles-replay.css";

const ignoreSelection = (): void => {};

type ShellMode = "run-replay" | "run-live" | "workspace";
type RightDrawer = "none" | "charts" | "details" | "provenance";

export function RunReplayShell() {
  const { timeline, cursor, selection, activePanel, openPortals, loadError } = useTimelineStore();
  const [worldTrace, setWorldTrace] = useState<ViewerContractTrace | null>(null);
  const [worldError, setWorldError] = useState<string | null>(null);
  const [runMeta, setRunMeta] = useState<RunMeta | null>(null);
  const [runMode, setRunMode] = useState<ShellMode | null>(null);
  const [workspaceCatalog, setWorkspaceCatalog] = useState<WorkspaceCatalog | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | undefined>();
  const [activeRunId, setActiveRunId] = useState<string | undefined>();
  const [loadingRunId, setLoadingRunId] = useState<string | undefined>();
  const [openingSimfile, setOpeningSimfile] = useState(false);
  const [skippedFrames, setSkippedFrames] = useState(0);
  const [sealed, setSealed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [rightDrawer, setRightDrawer] = useState<RightDrawer>("none");
  const [presentationTick, setPresentationTick] = useState<number | undefined>();
  const deepLinkApplied = useRef(false);
  const loadSeqRef = useRef(0);

  const selectSimfileGroup = useCallback((groupId: string): void => {
    loadSeqRef.current += 1;
    pause();
    setSelectedGroupId(groupId);
    setActiveRunId(undefined);
    setLoadingRunId(undefined);
    setRightDrawer("none");
    setOpenPortals([]);
    setPresentationTick(undefined);
    const url = new URL(window.location.href);
    if (url.searchParams.has("run")) {
      url.searchParams.delete("run");
      window.history.pushState({ groupId }, "", url.toString());
    }
  }, []);

  const openLocalSimfile = useCallback(async (): Promise<void> => {
    setOpeningSimfile(true);
    try {
      const response = await fetch("/api/workspace/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await response.json() as {
        cancelled?: boolean;
        error?: string;
        groupId?: string;
        catalog?: WorkspaceCatalog;
      };
      if (!response.ok) {
        if (data.error) setLoadError(data.error);
        return;
      }
      if (data.catalog) {
        setWorkspaceCatalog(data.catalog);
      }
      if (!data.cancelled && data.groupId) {
        selectSimfileGroup(data.groupId);
      }
    } finally {
      setOpeningSimfile(false);
    }
  }, [selectSimfileGroup]);

  const openRecordedRun = useCallback(async (runId?: string, syncUrl = false): Promise<void> => {
    const seq = ++loadSeqRef.current;
    pause();
    setLoadingRunId(runId);
    setLoadError("");
    setOpenPortals([]);
    setRightDrawer("none");
    setPresentationTick(undefined);
    try {
      const loaded = await fetchRecordedRun(runId);
      if (loadSeqRef.current !== seq) return;
      loadTimeline(loaded.timeline);
      setWorldTrace(loaded.worldTrace);
      setWorldError(loaded.worldError);
      setRunMeta(loaded.runMeta);
      setActiveRunId(runId);
      setActivePanel(initialReplayPanel(loaded.timeline, undefined, null));
      if (syncUrl && runId) writeUrlRunParam(runId);
    } catch (error) {
      if (loadSeqRef.current !== seq) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadSeqRef.current === seq) setLoadingRunId(undefined);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      const state = await fetchJson<{ mode?: string }>("/api/state");
      const mode: ShellMode = state.mode === "run-live"
        ? "run-live"
        : state.mode === "workspace"
          ? "workspace"
          : "run-replay";
      setRunMode(mode);

      if (mode === "workspace") {
        setSidebarOpen(true);
        const catalog = await fetchWorkspaceCatalog();
        setWorkspaceCatalog(catalog);
        const groups = buildWorkspaceGroups(catalog);
        const requested = readUrlRunParam();
        const requestedRun = requested
          ? catalog.runs.find((run) => run.id === requested)
          : undefined;
        if (requestedRun) {
          setSelectedGroupId(requestedRun.group);
          await openRecordedRun(requestedRun.id, false);
        } else {
          setSelectedGroupId(groups[0]?.id);
        }
        return;
      }

      if (mode === "run-live") {
        await streamLiveRun(controller.signal, {
          onCursor: setCursor,
          onRunMeta: setRunMeta,
          onSealed: (nextMode) => {
            setRunMode(nextMode);
            setSealed(true);
          },
          onSkippedFrames: (delta) => setSkippedFrames((count) => count + delta),
          onTimeline: loadTimeline,
          onWorldTrace: setWorldTrace,
        });
        return;
      }

      await openRecordedRun(undefined, false);
    };

    void load().catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    });
    return () => controller.abort();
  }, [openRecordedRun]);

  useEffect(() => {
    if (runMode !== "workspace" || !workspaceCatalog) return;
    const onPopState = () => {
      const requested = readUrlRunParam();
      const matched = requested
        ? workspaceCatalog.runs.find((run) => run.id === requested)
        : undefined;
      if (matched) {
        setSelectedGroupId(matched.group);
        void openRecordedRun(matched.id, false);
      } else {
        setActiveRunId(undefined);
        pause();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [openRecordedRun, runMode, workspaceCatalog]);

  useEffect(() => {
    if (!timeline || runMode === "run-live" || runMode === "workspace" || deepLinkApplied.current) return;
    deepLinkApplied.current = true;
    const parsed = parseDeepLink(window.location.search);
    applyDeepLink(timeline, parsed);
    setActivePanel(initialReplayPanel(timeline, parsed.panel, activePanel));
    return startDeepLinkSync();
  }, [timeline, runMode, activePanel]);

  useEffect(() => {
    if (openPortals.length > 0) setRightDrawer("none");
  }, [openPortals]);

  const world = useMemo(() => (worldTrace ? buildViewerWorld(worldTrace) : null), [worldTrace]);
  const spatialTickSpan = useMemo(() => {
    const samples = worldTrace?.spatial_samples ?? [];
    if (samples.length === 0) return { firstTick: undefined, lastTick: undefined };
    let firstTick = samples[0]!.tick;
    let lastTick = samples[0]!.tick;
    for (const sample of samples) {
      if (sample.tick < firstTick) firstTick = sample.tick;
      if (sample.tick > lastTick) lastTick = sample.tick;
    }
    return { firstTick, lastTick };
  }, [worldTrace]);
  const cadence = useMemo(
    () => derivePlaybackCadence({
      eventCount: timeline?.events.length ?? 0,
      firstTick: spatialTickSpan.firstTick,
      lastTick: spatialTickSpan.lastTick,
      tickDurationMs: worldTrace?.tick_duration_ms,
      speed: 1,
    }),
    [timeline, spatialTickSpan.firstTick, spatialTickSpan.lastTick, worldTrace?.tick_duration_ms],
  );
  const selectedNode = useMemo(
    () => world?.nodes.find((node) => node.scope === selection) ?? world?.nodes[0] ?? null,
    [world, selection],
  );
  const skin = viewerSkins[0]!;
  const uttered = useMemo(() => utteredEventIds(runMeta?.seedSpread), [runMeta]);
  const spreadDotIds = useMemo(() => seedSpreadEventIds(runMeta?.seedSpread), [runMeta]);
  const variableTick = useMemo(() => (timeline ? tickAtCursor(timeline, cursor, cadence) : undefined), [timeline, cursor, cadence]);
  const presentationTickAtCursor = useCallback((selectedCursor: number) => {
    if (!timeline) return undefined;
    const recordedTick = tickAtCursor(timeline, selectedCursor, cadence);
    if (recordedTick !== undefined) return recordedTick;
    if (!world || !selectedNode) return undefined;
    return worldMapPresentationTick(buildWorldMapRendererFrame({
      cursor: { eventId: timeline.events[selectedCursor]?.eventId, index: selectedCursor, max: Math.max(0, timeline.events.length - 1) },
      extensionData: world.viewerExtensionData,
      extensionIdentities: world.viewerExtensionIdentities,
      nodes: world.nodes,
      onSelect: ignoreSelection,
      selectedNodeId: selectedNode.id,
      spatialSamples: world.spatialSamples,
      tick: spatialTickSpan.firstTick ?? 0,
      tickDurationMs: world.tickDurationMs,
    }));
  }, [timeline, cadence, world, selectedNode, spatialTickSpan.firstTick]);
  const actionLog = useMemo<ActionLog | undefined>(() => timeline ? buildActionLog(timeline) : undefined, [timeline]);
  const actionRows = useMemo(() => actionLog ? actionLogUpToTick(actionLog, variableTick).length : 0, [actionLog, variableTick]);
  const totalActionRows = actionLog?.entries.length ?? 0;
  const hasConversation = useMemo(() => (timeline ? hasMeaningfulConversation(timeline) : false), [timeline]);
  const activeTick = presentationTick ?? variableTick;
  const handleSelectWorldNode = useCallback((id: string) => {
    if (!timeline) return;
    const node = world?.nodes.find((candidate) => candidate.id === id);
    if (!node) return;
    const hasDetails = node.scope.startsWith("variable:")
      || membraneForRef(timeline, node.scope) !== undefined
      || membraneForRepresentative(timeline, node.scope) !== undefined
      || eventsForElement(timeline, node.scope).length > 0;
    if (hasDetails) focusAndOpenPortal(node.scope);
  }, [timeline, world]);
  const sidebarFrame = useMemo(() => {
    if (!world || !selectedNode || !timeline) return undefined;
    return buildWorldMapRendererFrame({
      cursor: { eventId: timeline.events[cursor]?.eventId, index: cursor, max: Math.max(0, timeline.events.length - 1) },
      extensionData: world.viewerExtensionData,
      extensionIdentities: world.viewerExtensionIdentities,
      meta: runMeta?.meta,
      nodes: world.nodes,
      onSelect: handleSelectWorldNode,
      selectedNodeId: selectedNode.id,
      spatialSamples: world.spatialSamples,
      tick: activeTick ?? spatialTickSpan.firstTick ?? 0,
      tickDurationMs: world.tickDurationMs,
    });
  }, [activeTick, cursor, handleSelectWorldNode, runMeta?.meta, selectedNode, spatialTickSpan.firstTick, timeline, world]);
  const matchedRenderer = useMemo(() => (sidebarFrame ? selectWorldMapRenderer(sidebarFrame) : undefined), [sidebarFrame]);
  const toggleRightDrawer = useCallback((target: Exclude<RightDrawer, "none">) => {
    setOpenPortals([]);
    setRightDrawer((current) => (current === target ? "none" : target));
  }, []);

  const workspaceGroups = useMemo(
    () => (workspaceCatalog ? buildWorkspaceGroups(workspaceCatalog) : []),
    [workspaceCatalog],
  );
  const activeGroup = useMemo(
    () => workspaceGroups.find((group) => group.id === selectedGroupId) ?? workspaceGroups[0],
    [workspaceGroups, selectedGroupId],
  );
  const chartSamples = useMemo(() => {
    if (runMeta?.variableSamples && runMeta.variableSamples.some((row) => Object.keys(row.variables).length > 0)) {
      return runMeta.variableSamples;
    }
    return timeline ? extractCausalVariableSamples(timeline) : [];
  }, [runMeta?.variableSamples, timeline]);
  const hasCharts = chartSamples.length >= 2;

  if (loadError) {
    return <main className="viewer-shell replay-shell"><p className="replay-error">Failed to load run timeline: {loadError}</p></main>;
  }
  if (runMode === null || (!timeline && runMode !== "workspace")) {
    return <main className="viewer-shell replay-shell"><p className="replay-loading">loading run timeline…</p></main>;
  }

  const hasWorkspaceNav = runMode === "workspace" && workspaceCatalog !== null;
  const activeWorkspaceRun = workspaceCatalog?.runs.find((run) => run.id === activeRunId);
  const hasActiveRun = hasWorkspaceNav ? Boolean(activeRunId && timeline) : Boolean(timeline);
  const displayTitle = runMode === "run-live"
    ? (runMeta?.meta?.title ?? runMeta?.meta?.name ?? "live run")
    : activeWorkspaceRun
      ? shortRunLabel(activeWorkspaceRun)
      : (runMeta?.meta?.title ?? runMeta?.meta?.name ?? timeline?.runId ?? workspaceCatalog?.rootName ?? "Simfile");

  return (
    <main className={`viewer-shell replay-shell ${skin.className}`}>
      <RunReplayTopbar
        chartsOpen={rightDrawer === "charts"}
        detailsOpen={rightDrawer === "details"}
        displayTitle={displayTitle}
        groupLabel={hasWorkspaceNav ? activeGroup?.label : undefined}
        hasActiveRun={hasActiveRun}
        hasCharts={hasCharts}
        hasSidebar={hasWorkspaceNav}
        onSelectGroupBreadcrumb={activeGroup ? () => selectSimfileGroup(activeGroup.id) : undefined}
        onToggleCharts={() => toggleRightDrawer("charts")}
        onToggleDetails={() => toggleRightDrawer("details")}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        runId={timeline?.runId ?? activeRunId ?? ""}
        runMeta={runMeta}
        runMode={runMode}
        sealed={sealed}
        sidebarOpen={sidebarOpen}
        skippedFrames={skippedFrames}
      />

      <div className={hasWorkspaceNav && sidebarOpen ? "replay-grid" : "replay-grid sidebar-collapsed"}>
        {hasWorkspaceNav ? (
          <div className="replay-secondary-stack replay-left-stack">
            <WorkspaceNav
              catalog={workspaceCatalog}
              onOpenSimfile={() => { void openLocalSimfile(); }}
              onSelectGroup={selectSimfileGroup}
              openingSimfile={openingSimfile}
              selectedGroupId={activeGroup?.id}
            />
          </div>
        ) : null}

        {hasActiveRun && timeline ? (
          <ReplayPrimaryPane
            activePanel={activePanel ?? "map"}
            conversation={<ChatPane cursor={cursor} timeline={timeline} utteredEventIds={uttered} />}
            map={(
              <section className="replay-pane replay-map" aria-label="Simulation stage">
                {world && selectedNode ? (
                  <DefaultRunStage
                    actionRows={actionRows}
                    cursor={{
                      eventId: timeline.events[cursor]?.eventId,
                      index: cursor,
                      max: Math.max(0, timeline.events.length - 1),
                    }}
                    displayTitle={displayTitle}
                    extensionData={world.viewerExtensionData}
                    extensionIdentities={world.viewerExtensionIdentities}
                    nodes={world.nodes}
                    onSelect={handleSelectWorldNode}
                    presenceByAgent={world.presenceByAgent}
                    roomPaths={world.roomPaths}
                    rooms={world.roomGeometries}
                    runGroup={activeWorkspaceRun?.group}
                    runMeta={runMeta}
                    selectedNode={selectedNode}
                    spatialSamples={world.spatialSamples}
                    tick={activeTick}
                    tickDurationMs={world.tickDurationMs}
                    timeline={timeline}
                    totalActionRows={totalActionRows}
                    variableSamples={runMeta?.variableSamples}
                  />
                ) : (
                  <p className="replay-loading">{worldError ?? "loading world…"}</p>
                )}
              </section>
            )}
            onSelect={setActivePanel}
            showTabs={hasConversation || activePanel === "conversation"}
          />
        ) : activeGroup ? (
          <SimfileRunsStage
            group={activeGroup}
            loadingRunId={loadingRunId}
            onSelectRun={(nextId) => {
              const target = workspaceCatalog?.runs.find((run) => run.id === nextId);
              if (target) setSelectedGroupId(target.group);
              void openRecordedRun(nextId, true);
            }}
          />
        ) : (
          <section className="replay-primary workspace-empty-stage">
            <p className="replay-loading">
              {loadingRunId ? "Loading recorded run…" : "Select a Simfile from the sidebar to view its runs."}
            </p>
          </section>
        )}
      </div>

      {rightDrawer === "charts" && hasActiveRun && hasCharts ? (
        <aside className="right-inspector-drawer right-charts-drawer" aria-label="Run charts">
          <div className="provenance-header">
            <span className="provenance-title">charts · {displayTitle}</span>
            <button aria-label="Close charts" onClick={() => setRightDrawer("none")} type="button">×</button>
          </div>
          <div className="right-charts-body">
            <GenericMetricsStage
              tick={activeTick}
              variableSamples={chartSamples}
            />
          </div>
        </aside>
      ) : null}

      {rightDrawer === "details" && hasActiveRun && timeline ? (
        <aside className="right-inspector-drawer" aria-label="Run details">
          <div className="provenance-header">
            <span className="provenance-title">details · {displayTitle}</span>
            <button aria-label="Close run details" onClick={() => setRightDrawer("none")} type="button">×</button>
          </div>
          <div className="right-inspector-body">
            <EntitiesSidebar
              actionRows={actionRows} cursor={cursor} meta={runMeta?.meta}
              onSelectVariable={(variableId) => focusAndOpenPortal(`variable:${variableId}`)}
              renderer={matchedRenderer} rendererFrame={sidebarFrame}
              spatialSamples={world?.spatialSamples} tick={activeTick}
              timeline={timeline} totalActionRows={totalActionRows}
              variableSamples={runMeta?.variableSamples}
            />
            {runMeta ? (
              <details className="sidebar-provenance-disclosure">
                <summary>
                  <span>Provenance</span>
                  <span className="sidebar-provenance-summary-meta">
                    {runMeta.verdict
                      ? `${runMeta.verdict.artifactsVerified}/${runMeta.verdict.artifactsTotal} verified`
                      : "recorded"}
                  </span>
                </summary>
                <div className="sidebar-provenance-body">
                  {runMeta.engineProvenance ? (
                    <div>
                      <strong>Engine:</strong> {runMeta.engineProvenance.label}
                    </div>
                  ) : null}
                  {runMeta.provenance ? (
                    <button
                      className="topbar-details-btn"
                      onClick={() => setRightDrawer("provenance")}
                      type="button"
                    >
                      Inspect full provenance &amp; hashes
                    </button>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>
        </aside>
      ) : null}

      {rightDrawer === "provenance" && runMeta ? (
        <ProvenancePanel meta={runMeta} onClose={() => setRightDrawer("details")} />
      ) : null}

      {rightDrawer === "none" && hasActiveRun && openPortals.length > 0 ? (
        <StorylinePortal
          elementRef={openPortals[openPortals.length - 1]!} key={openPortals[openPortals.length - 1]!}
          stackIndex={0} variableSamples={runMeta?.variableSamples} variableTick={variableTick}
        />
      ) : null}

      {hasActiveRun && timeline ? (
        <ScrubBar
          firstTick={spatialTickSpan.firstTick} lastTick={spatialTickSpan.lastTick}
          onPresentationTickChange={setPresentationTick} presentationTickAtCursor={presentationTickAtCursor}
          seedSpreadEventIds={spreadDotIds} tickDurationMs={worldTrace?.tick_duration_ms}
        />
      ) : null}
    </main>
  );
}
