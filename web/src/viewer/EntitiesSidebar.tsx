import React, { useLayoutEffect, useMemo, useRef } from "react";

import type { RunTimeline } from "../store/timeline.js";
import { ActionFeedPane } from "./ActionFeedPane.js";
import { MindsRail } from "./ReplayPanes.js";
import { VariableGaugeRail, type RunMetaInfo, type RunMetaVariableSample } from "./RunMetaPanels.js";
import { spatialSampleAtTick } from "./spatialObjectModel.js";
import type { ViewerSpatialObjectSample, ViewerSpatialSample } from "./types.js";
import type {
  WorldMapRendererDefinition,
  WorldMapRendererFrame,
  WorldMapRendererInstance,
} from "./WorldMapRendererHost.js";

const formatMetric = (value: number): string => {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
};

interface SpatialSummary {
  count: number;
  meanSpeed?: number;
  polarization?: number;
}

const summarizeSpatialEntities = (
  entities: readonly ViewerSpatialObjectSample[],
): SpatialSummary | undefined => {
  if (entities.length === 0) return undefined;
  let speedSum = 0;
  let speedCount = 0;
  let vxSum = 0;
  let vySum = 0;
  for (const entity of entities) {
    if (!entity.velocity) continue;
    const speed = Math.hypot(entity.velocity[0], entity.velocity[1]);
    speedSum += speed;
    speedCount += 1;
    if (speed > 1e-9) {
      vxSum += entity.velocity[0] / speed;
      vySum += entity.velocity[1] / speed;
    }
  }
  return {
    count: entities.length,
    ...(speedCount > 0 ? { meanSpeed: speedSum / speedCount } : {}),
    ...(speedCount > 1 && (vxSum !== 0 || vySum !== 0)
      ? { polarization: Math.hypot(vxSum, vySum) / speedCount }
      : {}),
  };
};

function WorldSidebarHost({
  frame,
  renderer,
}: {
  frame: WorldMapRendererFrame;
  renderer: WorldMapRendererDefinition;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<WorldMapRendererInstance | null>(null);
  const frameRef = useRef(frame);
  frameRef.current = frame;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !renderer.mountSidebar) return;
    const instance = renderer.mountSidebar(host, frameRef.current);
    instanceRef.current = instance;
    return () => {
      instanceRef.current = null;
      instance.unmount();
    };
  }, [renderer]);

  useLayoutEffect(() => {
    instanceRef.current?.update(frame);
  }, [frame]);

  return (
    <div
      className="sidebar-extension-host"
      data-sidebar-renderer={renderer.id}
      ref={(host) => {
        hostRef.current = host;
      }}
    />
  );
}

function AggregateKpiCard({
  summary,
  tick,
}: {
  summary: SpatialSummary;
  tick?: number;
}) {
  return (
    <section className="sidebar-kpi-card" aria-label="Simulation summary">
      <header className="replay-pane-header">summary</header>
      <dl className="sidebar-kpi-grid">
        <div className="sidebar-kpi-item">
          <dt>entities</dt>
          <dd>{summary.count}</dd>
        </div>
        {tick !== undefined ? (
          <div className="sidebar-kpi-item">
            <dt>tick</dt>
            <dd>{tick}</dd>
          </div>
        ) : null}
        {summary.meanSpeed !== undefined ? (
          <div className="sidebar-kpi-item">
            <dt>mean speed</dt>
            <dd>{formatMetric(summary.meanSpeed)}</dd>
          </div>
        ) : null}
        {summary.polarization !== undefined ? (
          <div className="sidebar-kpi-item">
            <dt>alignment</dt>
            <dd>{formatMetric(summary.polarization)}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

export function EntitiesSidebar({
  actionRows,
  totalActionRows,
  cursor,
  meta,
  onSelectVariable,
  renderer,
  rendererFrame,
  spatialSamples,
  tick,
  timeline,
  variableSamples,
}: {
  actionRows: number;
  totalActionRows: number;
  cursor: number;
  meta?: RunMetaInfo;
  onSelectVariable: (variableId: string) => void;
  renderer?: WorldMapRendererDefinition;
  rendererFrame?: WorldMapRendererFrame;
  spatialSamples?: readonly ViewerSpatialSample[];
  tick?: number;
  timeline: RunTimeline;
  variableSamples?: RunMetaVariableSample[];
}) {
  const ownsSidebar = renderer?.ownedPrimarySurfaces?.includes("sidebar") ?? false;
  const hasInspectableEntities = useMemo(
    () => timeline.elements.some((element) => element.kind === "agent" || element.kind === "bank")
      || totalActionRows > 0,
    [timeline, totalActionRows],
  );
  const spatialSummary = useMemo(() => {
    if (!spatialSamples || spatialSamples.length === 0) return undefined;
    const activeTick = tick ?? spatialSamples[0]?.tick;
    if (activeTick === undefined) return undefined;
    return summarizeSpatialEntities(spatialSampleAtTick(spatialSamples, activeTick)?.objects ?? []);
  }, [spatialSamples, tick]);

  const showMeta = Boolean(meta?.title || meta?.description);
  const hasTrackedVariables = Boolean(variableSamples && variableSamples.length > 0);

  return (
    <div className="replay-secondary-stack replay-left-stack">
      {showMeta ? (
        <section className="sidebar-meta-card" aria-label="Simulation info">
          {meta?.title ? <h2 className="sidebar-meta-title">{meta.title}</h2> : null}
          {meta?.description ? <p className="sidebar-meta-description">{meta.description}</p> : null}
        </section>
      ) : null}

      {renderer?.mountSidebar && rendererFrame ? (
        <WorldSidebarHost frame={rendererFrame} renderer={renderer} />
      ) : null}

      {!ownsSidebar && hasTrackedVariables ? (
        <section className="sidebar-kpi-card" aria-label="Tracked metrics">
          <header className="replay-pane-header">metrics</header>
          <div className="sidebar-kpi-body">
            <VariableGaugeRail
              onSelectVariable={onSelectVariable}
              samples={variableSamples}
              tick={tick}
            />
          </div>
        </section>
      ) : null}

      {!ownsSidebar && spatialSummary && !hasInspectableEntities ? (
        <AggregateKpiCard summary={spatialSummary} tick={tick} />
      ) : null}

      {!ownsSidebar && totalActionRows > 0 ? (
        <details className="action-feed-drawer">
          <summary>action log · {actionRows} recorded rows through cursor</summary>
          <ActionFeedPane timeline={timeline} tick={tick} />
        </details>
      ) : null}

      {!ownsSidebar && hasInspectableEntities ? (
        <MindsRail cursor={cursor} heading="entities" timeline={timeline} />
      ) : null}
    </div>
  );
}
