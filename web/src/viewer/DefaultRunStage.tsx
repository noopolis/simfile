import { useEffect, useMemo, useRef } from "react";

import {
  Field2D,
  SIMFILE_UI_TOKENS,
  SeriesPlot,
  createHudHost,
  ensureSimfileUiStyles,
  formatMetricValue,
  type Field2DBounds,
  type Field2DItem,
  type SeriesPanel,
} from "../../../src/ui/index.js";
import type { RunTimeline } from "../store/timeline.js";
import type { RunMeta, RunMetaVariableSample } from "./RunMetaPanels.js";
import type { ViewerNode, ViewerSpatialSample } from "./types.js";
import { spatialSampleAtTick } from "./spatialObjectModel.js";
import { WorldMapRendererHost } from "./WorldMapRendererHost.js";
import type { ViewerPrimarySurface, WorldMapRendererFrame } from "./WorldMapRendererHost.js";
import { selectWorldMapRenderer } from "./worldMapRendererCatalog.js";
import { buildWorldMapRendererFrame } from "./worldMapRendererFrame.js";

const TIMELESS_GEOMETRY_SEED = 0;

const SERIES_COLORS = [
  SIMFILE_UI_TOKENS.accent,
  SIMFILE_UI_TOKENS.info,
  SIMFILE_UI_TOKENS.warn,
  SIMFILE_UI_TOKENS.violet,
  SIMFILE_UI_TOKENS.alert,
] as const;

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
  readonly runGroup?: string;
  readonly runMeta: RunMeta | null;
  readonly selectedNode: ViewerNode;
  readonly spatialSamples: ViewerSpatialSample[];
  readonly tick?: number;
  readonly tickDurationMs: number;
  readonly timeline: RunTimeline;
  readonly totalActionRows: number;
  readonly variableSamples?: readonly RunMetaVariableSample[];
}

function computeSpatialBounds(samples: readonly ViewerSpatialSample[]): Field2DBounds {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    for (const obj of sample.objects ?? []) {
      const x = obj.position[0] ?? 0;
      const y = obj.position[1] ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  }
  const padX = Math.max(0.5, (maxX - minX) * 0.06);
  const padY = Math.max(0.5, (maxY - minY) * 0.06);
  return {
    minX: minX - padX,
    maxX: maxX + padX,
    minY: minY - padY,
    maxY: maxY + padY,
  };
}

function GenericSpatialStage({
  onSelect,
  selectedNodeId,
  spatialSamples,
  tick,
}: {
  readonly onSelect: (id: string) => void;
  readonly selectedNodeId: string;
  readonly spatialSamples: readonly ViewerSpatialSample[];
  readonly tick: number;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const fieldRef = useRef<Field2D<{ id: string }> | null>(null);
  const hudHostRef = useRef<ReturnType<typeof createHudHost> | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const bounds = useMemo(() => computeSpatialBounds(spatialSamples), [spatialSamples]);

  useEffect(() => {
    ensureSimfileUiStyles();
    const host = hostRef.current;
    const hudEl = hudRef.current;
    if (!host || !hudEl) return;

    const field = new Field2D<{ id: string }>({
      ariaLabel: "Recorded 2D spatial field",
      onPick: (item) => {
        if (item.raw?.id) onSelectRef.current(item.raw.id);
      },
    });
    field.mount(host);
    const hud = createHudHost(hudEl);
    fieldRef.current = field;
    hudHostRef.current = hud;

    const syncSize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        field.resize({ width: rect.width, height: rect.height });
      }
    };
    syncSize();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(syncSize) : null;
    observer?.observe(host);

    return () => {
      observer?.disconnect();
      hud.destroy();
      field.destroy();
      fieldRef.current = null;
      hudHostRef.current = null;
    };
  }, []);

  useEffect(() => {
    const field = fieldRef.current;
    const hud = hudHostRef.current;
    if (!field || !hud) return;

    const sample = spatialSampleAtTick(spatialSamples as ViewerSpatialSample[], tick);
    const objects = sample?.objects ?? [];
    const items: Field2DItem<{ id: string }>[] = objects.map((obj) => {
      const vx = obj.velocity?.[0] ?? 0;
      const vy = obj.velocity?.[1] ?? 0;
      const speed = Math.hypot(vx, vy);
      const selected = obj.id === selectedNodeId;
      return {
        x: obj.position[0] ?? 0,
        y: obj.position[1] ?? 0,
        heading: speed > 1e-6 ? Math.atan2(vy, vx) : undefined,
        shape: speed > 1e-6 ? "chevron" : "dot",
        size: selected ? 4.4 : 3.4,
        color: selected ? SIMFILE_UI_TOKENS.ink : SIMFILE_UI_TOKENS.accent,
        selected,
        raw: { id: obj.id },
      };
    });

    field.setScene({ bounds, items });
    hud.update({
      title: { name: "2D spatial", detail: `Tick ${sample?.tick ?? tick}` },
      metrics: [
        { label: "Entities", value: objects.length, accent: true },
        { label: "Tick", value: sample?.tick ?? tick },
      ],
    });
  }, [bounds, selectedNodeId, spatialSamples, tick]);

  return (
    <div className="default-stage">
      <div className="default-stage-primitive" ref={hostRef} />
      <div className="default-stage-hud sf-hud" ref={hudRef} />
    </div>
  );
}

export function GenericMetricsStage({
  tick,
  variableSamples,
}: {
  readonly tick?: number;
  readonly variableSamples: readonly RunMetaVariableSample[];
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<SeriesPlot | null>(null);
  const hudHostRef = useRef<ReturnType<typeof createHudHost> | null>(null);

  const seriesMeta = useMemo(() => {
    const byName = new Map<string, Array<{ readonly tick: number; readonly value: number }>>();
    let xMin = Number.POSITIVE_INFINITY;
    let xMax = Number.NEGATIVE_INFINITY;
    for (const row of variableSamples) {
      if (row.tick < xMin) xMin = row.tick;
      if (row.tick > xMax) xMax = row.tick;
      for (const [name, value] of Object.entries(row.variables)) {
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        let bucket = byName.get(name);
        if (!bucket) {
          bucket = [];
          byName.set(name, bucket);
        }
        bucket.push({ tick: row.tick, value });
      }
    }
    const entries = [...byName.entries()]
      .filter(([, samples]) => samples.length > 0)
      .sort(([leftName, leftSamples], [rightName, rightSamples]) => {
        const leftVaries = leftSamples.some((s) => s.value !== leftSamples[0]!.value);
        const rightVaries = rightSamples.some((s) => s.value !== rightSamples[0]!.value);
        if (leftVaries !== rightVaries) return leftVaries ? -1 : 1;
        return leftName.localeCompare(rightName);
      });
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
      xMin = 0;
      xMax = 1;
    }
    return { entries, xMin, xMax };
  }, [variableSamples]);

  useEffect(() => {
    ensureSimfileUiStyles();
    const host = hostRef.current;
    const hudEl = hudRef.current;
    if (!host || !hudEl) return;

    const plot = new SeriesPlot({ ariaLabel: "Recorded run metrics" });
    plot.mount(host);
    const hud = createHudHost(hudEl);
    plotRef.current = plot;
    hudHostRef.current = hud;

    const syncSize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        plot.resize({ width: rect.width, height: rect.height });
      }
    };
    syncSize();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(syncSize) : null;
    observer?.observe(host);

    return () => {
      observer?.disconnect();
      hud.destroy();
      plot.destroy();
      plotRef.current = null;
      hudHostRef.current = null;
    };
  }, []);

  useEffect(() => {
    const plot = plotRef.current;
    const hud = hudHostRef.current;
    if (!plot || !hud) return;

    const cursorX = tick ?? seriesMeta.xMax;
    const visibleEntries = seriesMeta.entries.slice(0, 6);
    const panels: SeriesPanel[] = visibleEntries.map(([name, samples], index) => {
      const allPoints = samples.map((sample) => [sample.tick, sample.value] as const);
      const points = allPoints.filter(([sampleTick]) => sampleTick <= cursorX);
      return {
        title: name,
        series: [{
          color: SERIES_COLORS[index % SERIES_COLORS.length],
          points: points.length > 0 ? points : allPoints.slice(0, 1),
          allPoints,
        }],
      };
    });

    plot.setScene({
      xMin: seriesMeta.xMin,
      xMax: Math.max(seriesMeta.xMin + 1, seriesMeta.xMax),
      cursorX,
      xLabel: "tick",
      panels,
    });

    const metrics = visibleEntries.slice(0, 4).map(([name, samples], index) => {
      let current = samples[0]!;
      for (const sample of samples) {
        if (sample.tick <= cursorX) current = sample;
        else break;
      }
      return {
        label: name,
        value: formatMetricValue(current.value, 3),
        accent: index === 0,
      };
    });
    hud.update({
      title: { name: "Time series", detail: `Tick ${cursorX}` },
      metrics,
    });
  }, [seriesMeta, tick]);

  return (
    <div className="default-stage">
      <div className="default-stage-primitive" ref={hostRef} />
      <div className="default-stage-hud sf-hud" ref={hudRef} />
    </div>
  );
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
  runGroup,
  runMeta,
  selectedNode,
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
  if (hasSpatialObjects) {
    return (
      <GenericSpatialStage
        onSelect={onSelect}
        selectedNodeId={selectedNode.id}
        spatialSamples={spatialSamples}
        tick={geometryTick}
      />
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
