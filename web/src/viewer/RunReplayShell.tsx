import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  eventsForElement,
  focusAndOpenPortal,
  membraneForRef,
  membraneForRepresentative,
  setActivePanel,
  setOpenPortals,
  setSelection,
  useTimelineStore,
} from "../store/timeline.js";
import { applyDeepLink, parseDeepLink, startDeepLinkSync } from "../store/deepLink.js";
import { ScrubBar } from "../chrome/ScrubBar.js";
import { derivePlaybackCadence } from "../chrome/playbackCadence.js";
import { StorylinePortal } from "../portals/StorylinePortal.js";
import { ConsoleShell, useConsoleNav } from "../shell/index.js";
import { DefaultRunStage, extractCausalVariableSamples } from "./DefaultRunStage.js";
import { actionLogUpToTick, buildActionLog, type ActionLog } from "./actionLog.js";
import { ChatPane } from "./ReplayPanes.js";
import { ReplayPrimaryPane } from "./ReplayPrimaryPane.js";
import { RunDetailsPanel, type RunDrawer, type RunMapView } from "./RunDetailsPanel.js";
import { ProvenancePanel } from "./RunMetaPanels.js";
import { RunReplayTopbar } from "./RunReplayTopbar.js";
import {
  SimfileRunsStage,
  WorkspaceNav,
  buildWorkspaceGroups,
  shortRunLabel,
} from "./WorkspaceNav.js";
import { seedSpreadEventIds, utteredEventIds } from "./spreadModel.js";
import { tickAtCursor } from "./variableModel.js";
import { buildViewerWorld, viewerSkins } from "./worldModel.js";
import { buildWorldMapRendererFrame } from "./worldMapRendererFrame.js";
import { selectWorldMapRenderer, worldMapPresentationTick } from "./worldMapRendererCatalog.js";
import { hasMeaningfulConversation, initialReplayPanel } from "./replayPanel.js";
import { useRunActivity } from "./RunActivity.js";
import { useRunRecords } from "./useRunRecords.js";
import { WorldIndexChips } from "./WorldIndexChips.js";
import { buildWorldLibrary } from "./worldLibrary.js";
import "../styles-replay.css";

const ignoreSelection = (): void => {};

type RightDrawer = RunDrawer;

export function RunReplayShell() {
  const { timeline, cursor, selection, activePanel, openPortals, loadError, playing } = useTimelineStore();
  const { closeOnNarrow, navOpen: sidebarOpen, setNavOpen: setSidebarOpen } = useConsoleNav();
  const [mapView, setMapView] = useState<RunMapView>({ paletteId: "violet", showLabels: true });
  const [rightDrawer, setRightDrawer] = useState<RightDrawer>("none");
  const [presentationTick, setPresentationTick] = useState<number | undefined>();
  const deepLinkApplied = useRef(false);

  const resetShell = useCallback(() => {
    setRightDrawer("none");
    setPresentationTick(undefined);
  }, []);
  const {
    activeRunId, loadingRunId, openLocalSimfile, openRecordedRun, openingSimfile, runMeta, runMode,
    sealed, selectSimfileGroup, selectedGroupId, setSelectedGroupId, skippedFrames, workspaceCatalog,
    worldError, worldTrace,
  } = useRunRecords(resetShell);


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
  const activity = useRunActivity(timeline?.events, cursor, activeTick);
  const worldIndex = useMemo(() => buildWorldLibrary(world?.nodes ?? []), [world]);
  const [mapFocus, setMapFocus] = useState<{ id: string; seq: number } | undefined>();
  const pickWorldNode = useCallback((id: string) => {
    const node = world?.nodes.find((candidate) => candidate.id === id);
    if (node) setSelection(node.scope);
    handleSelectWorldNode(id);
    setMapFocus((current) => ({ id, seq: (current?.seq ?? 0) + 1 }));
  }, [handleSelectWorldNode, world]);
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
    return <main className="console no-footer"><p className="console-message replay-error">Failed to load run timeline: {loadError}</p></main>;
  }
  if (runMode === null || (!timeline && runMode !== "workspace")) {
    return <main className="console no-footer"><p className="console-message replay-loading">loading run timeline…</p></main>;
  }

  const hasWorkspaceNav = runMode === "workspace" && workspaceCatalog !== null;
  const activeWorkspaceRun = workspaceCatalog?.runs.find((run) => run.id === activeRunId);
  const hasActiveRun = hasWorkspaceNav ? Boolean(activeRunId && timeline) : Boolean(timeline);
  const displayTitle = runMode === "run-live"
    ? (runMeta?.meta?.title ?? runMeta?.meta?.name ?? "live run")
    : activeWorkspaceRun
      ? shortRunLabel(activeWorkspaceRun)
      : (runMeta?.meta?.title ?? runMeta?.meta?.name ?? timeline?.runId ?? workspaceCatalog?.rootName ?? "Simfile");

  const stage = hasActiveRun && timeline ? (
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
              {...(mapFocus ? { focus: mapFocus } : {})}
              hudBottom={activity.card}
              hudExtra={<WorldIndexChips groups={worldIndex} onPick={pickWorldNode} selectedId={world.nodes.find((node) => node.scope === selection)?.id} />}
              mapSelectionId={world.nodes.find((node) => node.scope === selection)?.id ?? ""}
              onToggleLabels={() => setMapView((view) => ({ ...view, showLabels: !view.showLabels }))}
              paletteId={mapView.paletteId}
              {...(world.plan ? { plan: world.plan } : {})}
              presenceByAgent={world.presenceByAgent}
              roomPaths={world.roomPaths}
              rooms={world.roomGeometries}
              {...(world.seed ? { seed: world.seed } : {})}
              runGroup={activeWorkspaceRun?.group}
              runMeta={runMeta}
              selectedNode={selectedNode}
              showLabels={mapView.showLabels}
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
      overlay={activity.card}
      showTabs={hasConversation || activePanel === "conversation"}
    />
  ) : activeGroup ? (
    <SimfileRunsStage
      group={activeGroup}
      loadingRunId={loadingRunId}
      onSelectRun={(nextId) => {
        const target = workspaceCatalog?.runs.find((run) => run.id === nextId);
        if (target) setSelectedGroupId(target.group);
        closeOnNarrow();
        void openRecordedRun(nextId, true);
      }}
    />
  ) : (
    <section className="replay-primary workspace-empty-stage">
      <p className="replay-loading">
        {loadingRunId ? "Loading recorded run…" : "Select a Simfile from the sidebar to view its runs."}
      </p>
    </section>
  );

  const details = rightDrawer === "provenance" && runMeta ? (
    <ProvenancePanel meta={runMeta} onClose={() => setRightDrawer("details")} />
  ) : (rightDrawer === "details" || rightDrawer === "charts" && hasCharts) && hasActiveRun && timeline ? (
    <RunDetailsPanel
      activeTick={activeTick}
      chartSamples={chartSamples}
      displayTitle={displayTitle}
      drawer={rightDrawer}
      entities={{
        actionRows, cursor, meta: runMeta?.meta,
        onSelectVariable: (variableId) => focusAndOpenPortal(`variable:${variableId}`),
        renderer: matchedRenderer, rendererFrame: sidebarFrame,
        spatialSamples: world?.spatialSamples, tick: activeTick,
        timeline, totalActionRows, variableSamples: runMeta?.variableSamples,
      }}
      mapView={mapView}
      onClose={() => setRightDrawer("none")}
      onMapView={setMapView}
      onOpenProvenance={() => setRightDrawer("provenance")}
      runMeta={runMeta}
    />
  ) : rightDrawer === "none" && hasActiveRun && openPortals.length > 0 ? (
    <StorylinePortal
      elementRef={openPortals[openPortals.length - 1]!} key={openPortals[openPortals.length - 1]!}
      stackIndex={0} variableSamples={runMeta?.variableSamples} variableTick={variableTick}
    />
  ) : null;

  return (
    <ConsoleShell
      className={`replay-shell ${skin.className}`}
      details={details}
      footer={hasActiveRun && timeline ? (
        <ScrubBar
          activity={activity.strip}
          firstTick={spatialTickSpan.firstTick} lastTick={spatialTickSpan.lastTick}
          onPresentationTickChange={setPresentationTick} presentationTickAtCursor={presentationTickAtCursor}
          seedSpreadEventIds={spreadDotIds} tickDurationMs={worldTrace?.tick_duration_ms}
        />
      ) : undefined}
      nav={hasWorkspaceNav ? (
        <WorkspaceNav
          catalog={workspaceCatalog}
          onOpenDetails={hasActiveRun ? () => toggleRightDrawer("details") : undefined}
          onOpenSimfile={() => { void openLocalSimfile(); }}
          onSelectGroup={(groupId) => {
            selectSimfileGroup(groupId);
            closeOnNarrow();
          }}
          openingSimfile={openingSimfile}
          recordingSummary={hasActiveRun && timeline ? `${timeline.events.length} recorded events` : undefined}
          selectedGroupId={activeGroup?.id}
        />
      ) : undefined}
      navOpen={sidebarOpen}
      onCloseNav={() => setSidebarOpen(false)}
      stage={<div className="console-stage">{stage}</div>}
      topbar={(
        <RunReplayTopbar
          chartsOpen={rightDrawer === "charts"}
          detailsOpen={rightDrawer === "details"}
          displayTitle={displayTitle}
          groupLabel={hasWorkspaceNav ? activeGroup?.label : undefined}
          hasActiveRun={hasActiveRun}
          hasCharts={hasCharts}
          hasSidebar={hasWorkspaceNav}
          playing={playing}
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
      )}
    />
  );
}
