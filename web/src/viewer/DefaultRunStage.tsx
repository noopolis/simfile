import { useEffect, useMemo, type ReactNode } from "react";

import { GenericMetricsStage } from "./GenericMetricsStage.js";
import type { RunTimeline } from "../store/timeline.js";
import type { RunMeta, RunMetaVariableSample } from "./RunMetaPanels.js";
import { LightMap } from "./lightMap/index.js";
import type { RoomGeometry, RoomPath, ViewerNode, ViewerPlan, ViewerPresenceEvent, ViewerSpatialSample } from "./types.js";
import { WorldMapRendererHost } from "./WorldMapRendererHost.js";
import type { ViewerPrimarySurface, WorldMapRendererFrame } from "./WorldMapRendererHost.js";
import { selectWorldMapRenderer } from "./worldMapRendererCatalog.js";
import { buildWorldMapRendererFrame } from "./worldMapRendererFrame.js";

const TIMELESS_GEOMETRY_SEED = 0;
const noPresence: Record<string, ViewerPresenceEvent[]> = {};
const noPaths: RoomPath[] = [];
const noRooms: RoomGeometry[] = [];

const IGNORED_METRIC_KEYS = new Set([
  "tick",
  "from_tick",
  "to_tick",
  "step",
  "index",
  "seed",
  "sim_time",
  "dt",
  "dt_s",
  "event_sequence",
  "activity_checksum",
]);

export function extractCausalVariableSamples(timeline: RunTimeline): RunMetaVariableSample[] {
  const byTick = new Map<number, Record<string, number>>();
  let currentTick = 0;
  let seqTick = 0;

  for (const event of timeline.events) {
    const payload = event.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
    const record = payload as Record<string, unknown>;

    if (event.type === "dynamics.step") {
      if (typeof record.to_tick === "number") currentTick = record.to_tick;
      else if (typeof record.from_tick === "number") currentTick = record.from_tick + 1;
      continue;
    }
    if (event.type.startsWith("dynamics.") || event.type.startsWith("world.")) continue;

    const inner = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
      ? (record.payload as Record<string, unknown>)
      : record;

    const numericEntries: Array<[string, number]> = [];
    for (const [key, value] of Object.entries(inner)) {
      if (IGNORED_METRIC_KEYS.has(key)) continue;
      if (typeof value === "number" && Number.isFinite(value)) {
        numericEntries.push([key, value]);
      }
    }
    if (numericEntries.length === 0) continue;

    const tick = typeof inner.tick === "number"
      ? inner.tick
      : typeof record.tick === "number"
        ? record.tick
        : currentTick > 0
          ? currentTick
          : ++seqTick;

    const bucket = byTick.get(tick) ?? {};
    for (const [key, value] of numericEntries) {
      bucket[key] = value;
    }
    byTick.set(tick, bucket);
  }

  return [...byTick.entries()]
    .sort(([left], [right]) => left - right)
    .map(([tick, variables]) => ({ tick, simTime: tick, variables }));
}

export interface DefaultRunStageProps {
  readonly actionRows: number;
  readonly cursor: WorldMapRendererFrame["cursor"];
  readonly displayTitle: string;
  readonly extensionData?: unknown;
  readonly extensionIdentities?: WorldMapRendererFrame["extensionIdentities"];
  readonly nodes: ViewerNode[];
  readonly onPrimarySurfaceOwnershipChange?: (surfaces: readonly ViewerPrimarySurface[]) => void;
  readonly onSelect: (id: string) => void;
  readonly onToggleLabels?: () => void;
  /** Focus request and extra map readouts, passed to the light map. */
  readonly focus?: { readonly id: string; readonly seq: number };
  readonly hudExtra?: ReactNode;
  readonly hudBottom?: ReactNode;
  /** The node the light map highlights; defaults to `selectedNode`. Empty highlights nothing. */
  readonly mapSelectionId?: string;
  readonly paletteId?: string;
  readonly plan?: ViewerPlan;
  readonly presenceByAgent?: Record<string, ViewerPresenceEvent[]>;
  readonly roomPaths?: RoomPath[];
  readonly rooms?: RoomGeometry[];
  readonly seed?: string;
  readonly runGroup?: string;
  readonly showLabels?: boolean;
  readonly runMeta: RunMeta | null;
  readonly selectedNode: ViewerNode;
  readonly spatialSamples: ViewerSpatialSample[];
  readonly tick?: number;
  readonly tickDurationMs: number;
  readonly timeline: RunTimeline;
  readonly totalActionRows: number;
  readonly variableSamples?: readonly RunMetaVariableSample[];
}

function RunOverviewStage({
  actionRows,
  cursorIndex,
  displayTitle,
  runMeta,
  tick,
  timeline,
  totalActionRows,
}: {
  readonly actionRows: number;
  readonly cursorIndex: number;
  readonly displayTitle: string;
  readonly runMeta: RunMeta | null;
  readonly tick?: number;
  readonly timeline: RunTimeline;
  readonly totalActionRows: number;
}) {
  const recentEvents = useMemo(() => {
    const end = Math.min(timeline.events.length, cursorIndex + 1);
    const start = Math.max(0, end - 8);
    return timeline.events.slice(start, end).reverse();
  }, [cursorIndex, timeline.events]);

  const verdict = runMeta?.verdict;
  const description = runMeta?.meta?.description;

  return (
    <div className="default-overview-stage">
      <div className="default-overview-card">
        <header className="default-overview-header">
          <span className="default-overview-kicker">Recorded run</span>
          <h2 className="default-overview-title">{displayTitle}</h2>
          {description ? <p className="default-overview-description">{description}</p> : null}
        </header>

        <div className="default-overview-kpis">
          <div className="default-overview-kpi">
            <span className="default-overview-kpi-label">Tick</span>
            <strong className="default-overview-kpi-value">{tick ?? 0}</strong>
          </div>
          <div className="default-overview-kpi">
            <span className="default-overview-kpi-label">Events</span>
            <strong className="default-overview-kpi-value">
              {Math.min(cursorIndex + 1, timeline.events.length)} / {timeline.events.length}
            </strong>
          </div>
          <div className="default-overview-kpi">
            <span className="default-overview-kpi-label">Actions</span>
            <strong className="default-overview-kpi-value">
              {actionRows} / {totalActionRows}
            </strong>
          </div>
          {verdict ? (
            <div className="default-overview-kpi">
              <span className="default-overview-kpi-label">Verified</span>
              <strong className="default-overview-kpi-value">
                {verdict.artifactsVerified} / {verdict.artifactsTotal}
              </strong>
            </div>
          ) : null}
        </div>

        {recentEvents.length > 0 ? (
          <section className="default-overview-feed" aria-label="Recent recorded events">
            <p className="default-overview-section-label">Recent events</p>
            <ul className="default-overview-events">
              {recentEvents.map((event) => (
                <li className="default-overview-event" key={event.eventId}>
                  <span className="default-overview-event-type">{event.type}</span>
                  <span className="default-overview-event-text">{event.text ?? event.viewClass}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

export function DefaultRunStage({
  actionRows,
  cursor,
  displayTitle,
  extensionData,
  extensionIdentities,
  nodes,
  onPrimarySurfaceOwnershipChange,
  onSelect,
  onToggleLabels,
  focus,
  hudBottom,
  hudExtra,
  mapSelectionId,
  paletteId,
  plan,
  presenceByAgent = noPresence,
  roomPaths = noPaths,
  rooms = noRooms,
  seed,
  runGroup,
  runMeta,
  selectedNode,
  showLabels = true,
  spatialSamples,
  tick,
  tickDurationMs,
  timeline,
  totalActionRows,
  variableSamples,
}: DefaultRunStageProps) {
  const geometryTick = tick ?? TIMELESS_GEOMETRY_SEED;
  const rendererFrame = useMemo(() => buildWorldMapRendererFrame({
    cursor,
    events: timeline.events,
    extensionData,
    extensionIdentities,
    meta: runMeta?.meta,
    nodes,
    onSelect,
    runGroup,
    runId: timeline.runId,
    selectedNodeId: selectedNode.id,
    spatialSamples: tick === undefined && cursor === undefined ? [] : spatialSamples,
    tick: geometryTick,
    tickDurationMs,
  }), [cursor, extensionData, extensionIdentities, geometryTick, nodes, onSelect, runGroup, runMeta?.meta, selectedNode.id, spatialSamples, tick, tickDurationMs, timeline.events, timeline.runId]);

  const worldMapRenderer = useMemo(
    () => selectWorldMapRenderer(rendererFrame),
    [rendererFrame],
  );

  useEffect(() => {
    onPrimarySurfaceOwnershipChange?.(worldMapRenderer?.ownedPrimarySurfaces ?? []);
    return () => onPrimarySurfaceOwnershipChange?.([]);
  }, [onPrimarySurfaceOwnershipChange, worldMapRenderer]);

  if (worldMapRenderer) {
    return (
      <div className="ascii-stage fixture-renderer-stage">
        <WorldMapRendererHost frame={rendererFrame} renderer={worldMapRenderer} />
      </div>
    );
  }

  const hasSpatialObjects = spatialSamples.some((sample) => (sample.objects?.length ?? 0) > 0);
  if (hasSpatialObjects || roomPaths.length > 0 || plan) {
    return (
      <div className="default-stage">
        <LightMap
          {...(focus ? { focus } : {})}
          hudBottom={hudBottom}
          hudExtra={hudExtra}
          nodes={nodes}
          onSelect={onSelect}
          {...(onToggleLabels ? { onToggleLabels } : {})}
          {...(paletteId ? { paletteId } : {})}
          {...(plan ? { plan } : {})}
          presenceByAgent={presenceByAgent}
          roomPaths={roomPaths}
          rooms={rooms}
          {...(seed ? { seed } : {})}
          selectedNodeId={mapSelectionId ?? selectedNode.id}
          showLabels={showLabels}
          spatialSamples={spatialSamples}
          tick={geometryTick}
          tickDurationMs={tickDurationMs}
        />
      </div>
    );
  }

  const effectiveVariableSamples = useMemo(() => {
    if (variableSamples && variableSamples.some((row) => Object.keys(row.variables).length > 0)) {
      return variableSamples;
    }
    return extractCausalVariableSamples(timeline);
  }, [timeline, variableSamples]);

  const hasVariables = effectiveVariableSamples.length >= 2
    && effectiveVariableSamples.some((row) => Object.keys(row.variables).length > 0);
  if (hasVariables) {
    return (
      <GenericMetricsStage
        tick={tick}
        variableSamples={effectiveVariableSamples}
      />
    );
  }

  return (
    <RunOverviewStage
      actionRows={actionRows}
      cursorIndex={cursor?.index ?? 0}
      displayTitle={displayTitle}
      runMeta={runMeta}
      tick={tick}
      timeline={timeline}
      totalActionRows={totalActionRows}
    />
  );
}
