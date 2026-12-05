import { useEffect, useMemo, useRef } from "react";

import {
  SIMFILE_UI_TOKENS,
  SeriesPlot,
  createHudHost,
  ensureSimfileUiStyles,
  formatMetricValue,
  type SeriesPanel,
} from "../../../src/ui/index.js";
import type { RunMetaVariableSample } from "./RunMetaPanels.js";

const SERIES_COLORS = [
  SIMFILE_UI_TOKENS.accent,
  SIMFILE_UI_TOKENS.info,
  SIMFILE_UI_TOKENS.warn,
  SIMFILE_UI_TOKENS.violet,
  SIMFILE_UI_TOKENS.alert,
] as const;

/** Recorded variables as stacked time series with the replay tick as cursor. */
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
