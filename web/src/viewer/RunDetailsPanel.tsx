import type { ComponentProps } from "react";

import { DetailSection, DetailsPanel } from "../shell/index.js";
import { GenericMetricsStage } from "./GenericMetricsStage.js";
import { EntitiesSidebar } from "./EntitiesSidebar.js";
import { lightDataPalettes } from "./lightMap/index.js";
import type { RunMeta, RunMetaVariableSample } from "./RunMetaPanels.js";

export type RunDrawer = "none" | "charts" | "details" | "provenance";

export interface RunMapView {
  readonly paletteId: string;
  readonly showLabels: boolean;
}

/** The run console's floating panels: details (selection, view, provenance) and charts. */
export function RunDetailsPanel({
  activeTick,
  chartSamples,
  displayTitle,
  drawer,
  entities,
  mapView,
  onClose,
  onMapView,
  onOpenProvenance,
  runMeta,
}: {
  activeTick?: number;
  chartSamples: readonly RunMetaVariableSample[];
  displayTitle: string;
  drawer: "charts" | "details";
  entities: ComponentProps<typeof EntitiesSidebar>;
  mapView: RunMapView;
  onClose: () => void;
  onMapView: (view: RunMapView) => void;
  onOpenProvenance: () => void;
  runMeta: RunMeta | null;
}) {
  if (drawer === "charts") {
    return (
      <DetailsPanel label="Run charts" onClose={onClose} title={`Charts · ${displayTitle}`}>
        <div className="details-chart">
          <GenericMetricsStage tick={activeTick} variableSamples={chartSamples} />
        </div>
      </DetailsPanel>
    );
  }
  return (
    <DetailsPanel label="Run details" onClose={onClose} title="Details">
      <DetailSection label="Run">
        <div className="details-entities">
          <EntitiesSidebar {...entities} />
        </div>
      </DetailSection>
      <DetailSection label="View">
        <label className="detail-field">
          <span>Data palette</span>
          <select
            aria-label="Data palette"
            onChange={(event) => onMapView({ ...mapView, paletteId: event.target.value })}
            value={mapView.paletteId}
          >
            {lightDataPalettes.map((palette) => <option key={palette.id} value={palette.id}>{palette.label}</option>)}
          </select>
        </label>
        <label className="detail-field">
          <span>Labels</span>
          <input
            checked={mapView.showLabels}
            onChange={(event) => onMapView({ ...mapView, showLabels: event.target.checked })}
            type="checkbox"
          />
        </label>
      </DetailSection>
      {runMeta ? (
        <DetailSection label="Provenance">
          <p className="detail-copy-quiet">
            {runMeta.verdict
              ? `${runMeta.verdict.artifactsVerified} of ${runMeta.verdict.artifactsTotal} artifacts verified`
              : "Recorded run"}
          </p>
          {runMeta.engineProvenance ? (
            <p className="detail-copy-quiet"><strong>Engine:</strong> {runMeta.engineProvenance.label}</p>
          ) : null}
          {runMeta.provenance ? (
            <button className="detail-action" onClick={onOpenProvenance} type="button">
              Inspect full provenance and hashes <span aria-hidden="true">↗</span>
            </button>
          ) : null}
        </DetailSection>
      ) : null}
    </DetailsPanel>
  );
}
