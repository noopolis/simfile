import { memo, useMemo, useState, type ReactNode } from "react";

import { LightMap } from "./lightMap/index.js";
import type { RenderSettings } from "./renderSettings.js";
import type { RoomGeometry, RoomPath, ViewerNode, ViewerPlan, ViewerPresenceEvent, ViewerSpatialSample } from "./types.js";
import { WorldMapRendererHost } from "./WorldMapRendererHost.js";
import { selectWorldMapRenderer } from "./worldMapRendererCatalog.js";
import { buildWorldMapRendererFrame } from "./worldMapRendererFrame.js";

interface WorldMapStageProps {
  focus?: { id: string; seq: number };
  hudExtra?: ReactNode;
  hudBottom?: ReactNode;
  nodes: ViewerNode[];
  onSelect: (id: string) => void;
  onToggleLabels: () => void;
  paletteId: string;
  plan?: ViewerPlan;
  presenceByAgent: Record<string, ViewerPresenceEvent[]>;
  renderSettings: RenderSettings;
  roomPaths: RoomPath[];
  rooms: RoomGeometry[];
  seed?: string;
  selectedNodeId: string;
  spatialSamples: ViewerSpatialSample[];
  themeKey: string;
  tick: number;
  tickDurationMs: number;
}

/**
 * The world console's map: a matching viewer extension draws it when the
 * project brings one; otherwise the built-in light map does.
 */
export const WorldMapStage = memo(function WorldMapStage({
  focus,
  hudBottom,
  hudExtra,
  nodes,
  onSelect,
  onToggleLabels,
  paletteId,
  plan,
  presenceByAgent,
  renderSettings,
  roomPaths,
  rooms,
  seed,
  selectedNodeId,
  spatialSamples,
  themeKey,
  tick,
  tickDurationMs,
}: WorldMapStageProps) {
  const [rendererFitRevision, setRendererFitRevision] = useState(0);
  const rendererFrame = useMemo(() => buildWorldMapRendererFrame({
    nodes,
    onSelect,
    selectedNodeId,
    spatialSamples,
    tick,
    tickDurationMs,
  }), [nodes, onSelect, selectedNodeId, spatialSamples, tick, tickDurationMs]);
  const worldMapRenderer = useMemo(() => selectWorldMapRenderer(rendererFrame), [rendererFrame]);

  if (worldMapRenderer) {
    return (
      <div className="map-stage fixture-renderer-stage">
        <WorldMapRendererHost fitRevision={rendererFitRevision} frame={rendererFrame} renderer={worldMapRenderer} />
        <div className="stage-hud">
          <div className="stage-hud-slot stage-hud-tr">
            <div className="hud-cluster" aria-label="World renderer">
              <button className="hud-pill" onClick={() => setRendererFitRevision((revision) => revision + 1)} type="button">Fit</button>
              <span className="hud-pill hud-pill-static">{worldMapRenderer.id}</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="map-stage">
      <LightMap
        agentScale={renderSettings.agentScale}
        {...(focus ? { focus } : {})}
        hudBottom={hudBottom}
        hudExtra={hudExtra}
        nodes={nodes}
        onSelect={onSelect}
        onToggleLabels={onToggleLabels}
        paletteId={paletteId}
        {...(plan ? { plan } : {})}
        presenceByAgent={presenceByAgent}
        roomPaths={roomPaths}
        roomScale={renderSettings.roomScale}
        rooms={rooms}
        {...(seed ? { seed } : {})}
        selectedNodeId={selectedNodeId}
        showLabels={renderSettings.showLabels}
        spatialSamples={spatialSamples}
        themeKey={themeKey}
        tick={tick}
        tickDurationMs={tickDurationMs}
      />
    </div>
  );
});
