import { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ConsoleShell, ConsoleTopbar, useConsoleNav } from "../shell/index.js";
import type { SkinResponse, ViewerDerivedWorld, ViewerEvent, ViewerLedgerFact, ViewerState, ViewerWorldErrorResponse, ViewerWorldResponse } from "./types.js";
import { causeBranches } from "./activityModel.js";
import { CauseCard } from "./CauseCard.js";
import { WorldIndexChips } from "./WorldIndexChips.js";
import { WorldMapStage } from "./WorldMapStage.js";
import { SpatialPlaybackControls } from "./SpatialPlaybackControls.js";
import { replayModeErrorHeadline, replayMissingArtifactMessage, isReplayWorldError } from "./traceFixture.js";
import { defaultRenderSettings } from "./renderSettings.js";
import { WorldDetailsPanel } from "./WorldDetailsPanel.js";
import { buildWorldLibrary } from "./worldLibrary.js";
import { buildViewerWorld, viewerSkins } from "./worldModel.js";

const fetchJson = async <T,>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) {
    const body = await response.text();
    const fallbackError = `GET ${url} failed with ${response.status}`;
    let parsed: unknown;
    try {
      parsed = body.length > 0 ? JSON.parse(body) : undefined;
    } catch {
      throw new Error(fallbackError);
    }
    if (
      typeof parsed === "object"
      && parsed !== null
      && "error" in parsed
    ) {
      throw parsed as ViewerWorldErrorResponse;
    }
    throw new Error(fallbackError);
  }
  return response.json() as Promise<T>;
};

const formatWorldError = (error: unknown): string => {
  if (!isReplayWorldError(error)) {
    if (typeof error === "object" && error !== null && "error" in error && typeof (error as ViewerWorldErrorResponse).error === "string") {
      return (error as ViewerWorldErrorResponse).error;
    }
    return error instanceof Error ? error.message : typeof error === "string" ? error : "Failed to load run trace from /api/world.";
  }

  const missingArtifacts = error.missing_artifacts?.length ? error.missing_artifacts : [];
  if (missingArtifacts.length > 0 && error.source_path !== undefined) {
    return replayMissingArtifactMessage(error.source_path, missingArtifacts);
  }
  return error.error;
};

const normalizeWorldError = (error: unknown): ViewerWorldErrorResponse | Error | string => {
  if (isReplayWorldError(error) || (typeof error === "object" && error !== null && "error" in error && typeof (error as ViewerWorldErrorResponse).error === "string")) {
    return error as ViewerWorldErrorResponse;
  }
  if (error instanceof Error) return error;
  if (typeof error === "string") return error;
  return "failed to load viewer trace";
};

const worldErrorHeadline = (error: unknown): string =>
  isReplayWorldError(error) ? replayModeErrorHeadline : "VIEWER TRACE ERROR";
export const SimfileViewerApp = () => {
  const [state, setState] = useState<ViewerState | null>(null);
  const [skins, setSkins] = useState<SkinResponse | null>(null);
  const [world, setWorld] = useState<ViewerDerivedWorld | null>(null);
  const [worldLoadError, setWorldLoadError] = useState<ViewerWorldErrorResponse | Error | string | null>(null);
  const [events, setEvents] = useState<ViewerEvent[]>([]);
  const [tick, setTick] = useState(0);
  const [runId, setRunId] = useState("");
  const [runName, setRunName] = useState("loading");
  const [playbackStatus, setPlaybackStatus] =
    useState<"live" | "completed" | "failed">("live");
  const [selectionId, setSelectionId] = useState("");
  const [skinId, setSkinId] = useState(viewerSkins[0]!.id);
  const [renderSettings, setRenderSettings] = useState(defaultRenderSettings);
  const sceneRenderSettings = useDeferredValue(renderSettings);
  const [paletteId, setPaletteId] = useState("violet");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [focus, setFocus] = useState<{ id: string; seq: number } | undefined>();
  const { closeOnNarrow } = useConsoleNav();
  const hasSpatialSamplesRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    let stream: EventSource | null = null;
    void fetchJson<ViewerState>("/api/state").then(setState);
    void fetchJson<SkinResponse>("/api/skins").then(setSkins);
    const refreshWorld = () => fetchJson<ViewerWorldResponse>("/api/world")
      .then((response) => {
        if (disposed) return null;
        const nextWorld = buildViewerWorld(response.trace);
        hasSpatialSamplesRef.current = nextWorld.spatialSamples.length > 0;
        setWorld(nextWorld);
        setRunId(response.run_id);
        setRunName(response.run_name || response.trace.run_name || response.run_id);
        setPlaybackStatus(response.trace.playback_status ?? "live");
        setWorldLoadError(null);
        setSelectionId((current) =>
          current || nextWorld.nodes.find((node) => node.kind === "room")?.id || nextWorld.nodes[0]?.id || "");
        return response.trace.playback_status ?? "live";
      })
      .catch((error: unknown) => {
        if (!disposed) setWorldLoadError(normalizeWorldError(error));
        return null;
      });

    const connectStream = () => {
      if (disposed || stream !== null) return;
      stream = new EventSource("/api/events");
      stream.onmessage = (message) => {
        const event = JSON.parse(message.data) as ViewerEvent;
        if (event.type === "sim.tick" && typeof event.tick === "number") {
          if (!hasSpatialSamplesRef.current) setTick(event.tick);
          void refreshWorld().then((status) => {
            if (status !== null && status !== "live") {
              stream?.close();
              stream = null;
            }
          });
        }
        startTransition(() => {
          setEvents((current) => [event, ...current].slice(0, 16));
        });
      };
    };

    void refreshWorld().then((status) => {
      if (status === "live") connectStream();
    });

    return () => {
      disposed = true;
      stream?.close();
      stream = null;
    };
  }, []);

  useEffect(() => {
    if (!world) {
      return;
    }
    if (!world.nodes.some((node) => node.id === selectionId)) {
      setSelectionId(world.nodes[0]?.id ?? "");
    }
  }, [selectionId, world]);

  const selectedNode = useMemo(
    () => world?.nodes.find((node) => node.id === selectionId) ?? world?.nodes[0] ?? null,
    [selectionId, world],
  );
  const selectedSkin = useMemo(
    () => viewerSkins.find((skin) => skin.id === skinId) ?? viewerSkins[0]!,
    [skinId],
  );
  const updateRenderSettings = useCallback((settings: typeof defaultRenderSettings) => {
    startTransition(() => setRenderSettings(settings));
  }, []);
  const toggleLabels = useCallback(() => {
    setRenderSettings((current) => ({ ...current, showLabels: !current.showLabels }));
  }, []);
  const library = useMemo(() => buildWorldLibrary(world?.nodes ?? []), [world]);
  const activity = useMemo(() => (world?.facts ?? [])
    .filter((fact) => fact.kind !== "clock.sync")
    .map((fact) => ({ agentic: fact.provenance === "agentic", tick: fact.tick })), [world]);
  const factsById = useMemo(() => new Map((world?.facts ?? []).map((fact) => [fact.event_id, fact] as const)), [world]);
  const causeCard = useMemo(() => {
    const facts = world?.facts ?? [];
    let latest: ViewerLedgerFact | undefined;
    for (const fact of facts) {
      if (fact.kind !== "clock.sync" && fact.tick <= tick) latest = fact;
    }
    if (!latest) return null;
    return (
      <CauseCard
        causes={causeBranches(latest.event_id, factsById, (cause, id) => ({ actor: cause.actor, id, type: cause.kind }))}
        event={{ actor: latest.actor, tickLabel: `tick ${latest.tick}`, text: latest.detail, type: latest.kind }}
      />
    );
  }, [factsById, tick, world]);
  const skinOptions = skins?.options.length
    ? viewerSkins.filter((skin) => skins.options.some((option) => option.id === skin.id))
    : viewerSkins;
  const livePlayback = state?.mode === "live" && playbackStatus === "live";
  const presentationMode = state?.mode === "live" && playbackStatus !== "live"
    ? `replay ${playbackStatus}`
    : state?.mode ?? "loading";
  const statusSubtitle = `${presentationMode} · tick ${
    Number.isInteger(tick) ? tick : tick.toFixed(1)
  }`;

  const topbar = (title: string, kicker: string) => (
    <ConsoleTopbar
      detailsOpen={detailsOpen}
      kicker={kicker}
      markRunning={livePlayback}
      {...(world ? { onToggleDetails: () => setDetailsOpen((open) => !open) } : {})}
      status={{ label: livePlayback ? "Live" : "Recorded replay", live: livePlayback }}
      title={title}
    />
  );

  if (worldLoadError !== null) {
    const replayError = isReplayWorldError(worldLoadError) ? worldLoadError : null;
    const missingArtifacts = replayError?.missing_artifacts?.length ?? 0;
    return (
      <ConsoleShell
        className={selectedSkin.className}
        navOpen={false}
        onCloseNav={closeOnNarrow}
        stage={(
          <div className="console-message">
            <p className="section-label">{worldErrorHeadline(worldLoadError)}</p>
            <p>{formatWorldError(worldLoadError)}</p>
            {missingArtifacts ? <p>Required artifacts: {replayError?.missing_artifacts?.join(", ")}</p> : null}
            {state?.mode === "replay" || replayError?.mode === "replay"
              ? <p>No synthetic fallback trace is available in replay mode.</p>
              : null}
            <p>Replay depends on a sealed run directory artifact bundle in <code>sourcePath</code>.</p>
          </div>
        )}
        topbar={topbar(runName, "replay unavailable")}
      />
    );
  }

  if (!world || !selectedNode) {
    return (
      <ConsoleShell
        className={selectedSkin.className}
        navOpen={false}
        onCloseNav={closeOnNarrow}
        stage={<p className="console-message">Loading run trace…</p>}
        topbar={topbar(runName, "loading run trace")}
      />
    );
  }

  const selectNode = (id: string) => {
    setSelectionId(id);
    setDetailsOpen(true);
  };
  const pickNode = (id: string) => {
    selectNode(id);
    setFocus((current) => ({ id, seq: (current?.seq ?? 0) + 1 }));
  };

  return (
    <ConsoleShell
      className={selectedSkin.className}
      details={detailsOpen ? (
        <WorldDetailsPanel
          events={events}
          onClose={() => setDetailsOpen(false)}
          onPalette={setPaletteId}
          onRenderSettings={updateRenderSettings}
          onSelect={setSelectionId}
          onSkin={setSkinId}
          paletteId={paletteId}
          renderSettings={renderSettings}
          runId={runId}
          selectedNode={selectedNode}
          skinId={skinId}
          skins={skinOptions}
          state={state}
          tick={tick}
          world={world}
        />
      ) : null}
      footer={world.spatialSamples.length > 0 ? (
        <SpatialPlaybackControls
          activity={activity}
          live={livePlayback}
          onTick={setTick}
          runId={runId}
          samples={world.spatialSamples}
          tickDurationMs={world.tickDurationMs}
        />
      ) : undefined}
      navOpen={false}
      onCloseNav={closeOnNarrow}
      stage={(
        <div className="console-stage">
          <WorldMapStage
            {...(focus ? { focus } : {})}
            hudBottom={causeCard}
            hudExtra={<WorldIndexChips groups={library} onPick={pickNode} selectedId={selectedNode.id} />}
            nodes={world.nodes}
            onSelect={selectNode}
            onToggleLabels={toggleLabels}
            paletteId={paletteId}
            {...(world.plan ? { plan: world.plan } : {})}
            presenceByAgent={world.presenceByAgent}
            renderSettings={sceneRenderSettings}
            roomPaths={world.roomPaths}
            rooms={world.roomGeometries}
            {...(world.seed ? { seed: world.seed } : {})}
            selectedNodeId={selectedNode.id}
            spatialSamples={world.spatialSamples}
            themeKey={selectedSkin.id}
            tick={tick}
            tickDurationMs={world.tickDurationMs}
          />
        </div>
      )}
      topbar={topbar(runName, statusSubtitle)}
    />
  );
};
