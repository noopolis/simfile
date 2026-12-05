import { DetailList, DetailSection, DetailsPanel } from "../shell/index.js";
import { lightDataPalettes } from "./lightMap/index.js";
import { NodeDetails } from "./NodeDetails.js";
import { RenderSettingsPanel } from "./RenderSettingsPanel.js";
import type { RenderSettings } from "./renderSettings.js";
import type { ViewerDerivedWorld, ViewerEvent, ViewerNode, ViewerState } from "./types.js";
import { WorldHud } from "./WorldHud.js";
import type { ViewerSkin } from "./worldModel.js";

export interface WorldDetailsPanelProps {
  readonly events: readonly ViewerEvent[];
  readonly onClose: () => void;
  readonly onPalette: (id: string) => void;
  readonly onRenderSettings: (settings: RenderSettings) => void;
  readonly onSelect: (id: string) => void;
  readonly onSkin: (id: string) => void;
  readonly paletteId: string;
  readonly renderSettings: RenderSettings;
  readonly runId: string;
  readonly selectedNode: ViewerNode;
  readonly skinId: string;
  readonly skins: readonly ViewerSkin[];
  readonly state: ViewerState | null;
  readonly tick: number;
  readonly world: ViewerDerivedWorld;
}

/** The world console's floating details: selection, view options, events and run context. */
export function WorldDetailsPanel({
  events,
  onClose,
  onPalette,
  onRenderSettings,
  onSelect,
  onSkin,
  paletteId,
  renderSettings,
  runId,
  selectedNode,
  skinId,
  skins,
  state,
  tick,
  world,
}: WorldDetailsPanelProps) {
  const hasInspections = world.inspectionSamples.length > 0 || Object.keys(world.inspectionsByNode).length > 0;
  return (
    <DetailsPanel label="World details" onClose={onClose} title="Details">
      <DetailSection label="Selection">
        <NodeDetails
          inspection={world.inspectionsByNode[selectedNode.id]}
          inspectionSamples={world.inspectionSamples}
          node={selectedNode}
          spatialSamples={world.spatialSamples}
          tick={tick}
        />
      </DetailSection>
      {hasInspections ? (
        <DetailSection label="Public world state">
          <WorldHud
            inspectionsByNode={world.inspectionsByNode}
            inspectionSamples={world.inspectionSamples}
            nodes={world.nodes}
            onSelect={onSelect}
            selectedNodeId={selectedNode.id}
            spatialSamples={world.spatialSamples}
            tick={tick}
          />
        </DetailSection>
      ) : null}
      <DetailSection label="View">
        <label className="detail-field">
          <span>Console theme</span>
          <select aria-label="Console theme" onChange={(event) => onSkin(event.target.value)} value={skinId}>
            {skins.map((skin) => <option key={skin.id} value={skin.id}>{skin.label}</option>)}
          </select>
        </label>
        <label className="detail-field">
          <span>Data palette</span>
          <select aria-label="Data palette" onChange={(event) => onPalette(event.target.value)} value={paletteId}>
            {lightDataPalettes.map((palette) => <option key={palette.id} value={palette.id}>{palette.label}</option>)}
          </select>
        </label>
        <RenderSettingsPanel onChange={onRenderSettings} settings={renderSettings} />
      </DetailSection>
      <DetailSection label={`Events · ${world.ledgerRows.length + events.length}`}>
        <ol className="detail-events">
          {events.slice(0, 4).map((event, index) => (
            <li key={`${event.type}:${event.tick ?? index}`}>
              <span className="detail-event-time">{event.tick ? `t+${event.tick}` : "now"}</span>
              <span className="detail-event-type">{event.type}</span>
              <span className="detail-event-text">{event.message ?? event.at ?? "stream"}</span>
            </li>
          ))}
          {world.ledgerRows.map((row, index) => (
            <li key={`${row.time}:${row.type}:${index}`}>
              <span className="detail-event-time">{row.time}</span>
              <span className="detail-event-type">{row.type}</span>
              <span className="detail-event-text">{row.actor} → {row.target} · {row.detail}</span>
            </li>
          ))}
        </ol>
      </DetailSection>
      <DetailSection label="Recording">
        <DetailList
          rows={[
            ["run", runId || "unknown"],
            ["mode", state?.mode ?? "loading"],
            ["source", state?.sourcePath ?? "."],
            ["state", state?.statePath ?? "run record"],
            ["selected", selectedNode.scope],
          ]}
        />
      </DetailSection>
    </DetailsPanel>
  );
}
