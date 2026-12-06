import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { LightMapController } from "./lightController.js";
import { lightDataPalette } from "./lightPalette.js";
import type { LightFrame, LightWorldInput } from "./lightScene.js";

export interface LightMapProps extends Omit<LightWorldInput, "roomScale"> {
  readonly agentScale?: number;
  /** A focus request: the map centres on `id` whenever `seq` changes. */
  readonly focus?: { readonly id: string; readonly seq: number };
  /** Extra readouts beside the metrics, such as the world index chips. */
  readonly hudExtra?: ReactNode;
  /** A card for the bottom-left corner, such as the event at the cursor. */
  readonly hudBottom?: ReactNode;
  readonly onSelect: (id: string) => void;
  readonly onToggleLabels?: () => void;
  readonly paletteId?: string;
  readonly roomScale?: number;
  readonly selectedNodeId: string;
  readonly showLabels?: boolean;
  /** Changes when the console theme or skin changes, so the map re-reads its tokens. */
  readonly themeKey?: string;
  readonly tick: number;
}

interface FrameSummary {
  readonly bodies: number;
  readonly moving: number;
  readonly walkers: number;
}

const summarize = (frame: LightFrame): FrameSummary => ({
  bodies: frame.bodies.length,
  moving: frame.actors.filter((actor) => actor.moving).length,
  walkers: frame.actors.length,
});

const formatTick = (tick: number): string => Number.isInteger(tick) ? String(tick) : tick.toFixed(1);

/**
 * The built-in world map: a top-down Canvas 2D view of places, streets,
 * walkers and bodies. Viewer extensions replace it; it never owns time.
 */
export function LightMap({
  agentScale = 1,
  focus,
  hudBottom,
  hudExtra,
  nodes,
  onSelect,
  onToggleLabels,
  paletteId = "violet",
  plan,
  presenceByAgent,
  roomPaths,
  roomScale = 1,
  rooms,
  seed,
  selectedNodeId,
  showLabels = true,
  spatialSamples,
  themeKey,
  tick,
  tickDurationMs,
}: LightMapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<LightMapController | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [summary, setSummary] = useState<FrameSummary>({ bodies: 0, moving: 0, walkers: 0 });

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const controller = new LightMapController(
      canvas,
      (id) => onSelectRef.current(id),
      (frame) => {
        const next = summarize(frame);
        setSummary((current) => current.walkers === next.walkers && current.moving === next.moving
          && current.bodies === next.bodies ? current : next);
      },
    );
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    controllerRef.current?.setWorld({ nodes, ...(plan ? { plan } : {}), presenceByAgent, roomPaths, roomScale, rooms, ...(seed ? { seed } : {}), spatialSamples, tickDurationMs });
  }, [nodes, plan, presenceByAgent, roomPaths, roomScale, rooms, seed, spatialSamples, tickDurationMs]);

  useLayoutEffect(() => {
    controllerRef.current?.setView({ agentScale, paletteId, selectedId: selectedNodeId, showLabels, tick });
  }, [agentScale, paletteId, selectedNodeId, showLabels, tick]);

  useEffect(() => {
    controllerRef.current?.refreshTheme();
  }, [themeKey]);

  useEffect(() => {
    if (focus) controllerRef.current?.focus(focus.id);
  }, [focus?.id, focus?.seq]);

  const places = plan ? plan.places.length : rooms.length;
  const palette = lightDataPalette(paletteId);
  const paletteStyle = {
    "--map-body": palette.body,
    "--map-rest": palette.walkerRest,
    "--map-walker": palette.walker,
  } as CSSProperties;
  return (
    <div className="light-map" style={paletteStyle}>
      <canvas
        aria-label={`World map at tick ${formatTick(tick)}: ${places} places, ${summary.walkers} walkers, ${summary.bodies} bodies`}
        className="light-map-canvas"
        ref={canvasRef}
        role="img"
      />
      <div className="stage-hud">
        <div className="stage-hud-slot stage-hud-tl">
          <div className="hud-metrics" aria-label="Map readout">
            <span className="hud-metric"><small>Tick</small><b data-accent="true">{formatTick(tick)}</b></span>
            <span className="hud-metric"><small>Places</small><b>{places}</b></span>
            <span className="hud-metric"><small>Walkers</small><b>{summary.walkers}</b></span>
            <span className="hud-metric"><small>Moving</small><b>{summary.moving}</b></span>
            {summary.bodies > 0 ? <span className="hud-metric"><small>Bodies</small><b>{summary.bodies}</b></span> : null}
          </div>
          {hudExtra}
        </div>
        <div className="stage-hud-slot stage-hud-tr">
          <div className="hud-cluster" aria-label="Map controls">
            <button className="hud-pill" onClick={() => controllerRef.current?.fit()} title="Fit the world (double click)" type="button">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg>
              Fit
            </button>
            {onToggleLabels ? (
              <button aria-pressed={showLabels} className="hud-pill" onClick={onToggleLabels} type="button">
                <span className="hud-dot" aria-hidden="true" />
                Labels
              </button>
            ) : null}
          </div>
        </div>
        {hudBottom ? <div className="stage-hud-slot stage-hud-bl">{hudBottom}</div> : null}
        <div className="stage-hud-slot stage-hud-br">
          <div className="hud-legend" aria-label="Legend">
            <span><i className="legend-moving" aria-hidden="true" />moving</span>
            {plan ? <span><i className="legend-waiting" aria-hidden="true" />waiting</span> : null}
            <span><i className={plan ? "legend-home" : "legend-resting"} aria-hidden="true" />at a place</span>
            {summary.bodies > 0 ? <span><i className="legend-body" aria-hidden="true" />body</span> : null}
            <span className="hud-hint">drag to pan · scroll to zoom</span>
          </div>
        </div>
      </div>
    </div>
  );
}
