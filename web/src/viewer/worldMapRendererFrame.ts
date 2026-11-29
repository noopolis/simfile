import type { WorldMapRendererFrame } from "./WorldMapRendererHost.js";
import { activeViewerLiveSession } from "./liveSessionRegistry.js";
import type { ViewerNode, ViewerSpatialSample } from "./types.js";

export const buildWorldMapRendererFrame = (input: Readonly<{
  nodes: readonly ViewerNode[];
  onSelect: (id: string) => void;
  selectedNodeId: string;
  spatialSamples: readonly ViewerSpatialSample[];
  tick: number;
  tickDurationMs: number;
  extensionData?: unknown;
  extensionIdentities?: WorldMapRendererFrame["extensionIdentities"];
  cursor?: WorldMapRendererFrame["cursor"];
  meta?: WorldMapRendererFrame["meta"];
  events?: WorldMapRendererFrame["events"];
  runId?: string;
  runGroup?: string;
  live?: WorldMapRendererFrame["live"];
}>): WorldMapRendererFrame => withLive(input.live ?? activeViewerLiveSession(), {
  nodes: input.nodes,
  onSelect: input.onSelect,
  selectedNodeId: input.selectedNodeId,
  spatialSamples: input.spatialSamples,
  tick: input.tick,
  tickDurationMs: input.tickDurationMs,
  ...(input.extensionData === undefined ? {} : { extensionData: input.extensionData }),
  ...(input.extensionIdentities === undefined ? {} : { extensionIdentities: input.extensionIdentities }),
  ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  ...(input.meta === undefined ? {} : { meta: input.meta }),
  ...(input.events === undefined ? {} : { events: input.events }),
  ...(input.runId === undefined ? {} : { runId: input.runId }),
  ...(input.runGroup === undefined ? {} : { runGroup: input.runGroup }),
});

const withLive = (
  live: WorldMapRendererFrame["live"],
  frame: Omit<WorldMapRendererFrame, "live">,
): WorldMapRendererFrame => Object.freeze(live === undefined ? frame : { ...frame, live });
