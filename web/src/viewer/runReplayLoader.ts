import type { RunTimeline } from "../store/timeline.js";
import type { RunMeta } from "./RunMetaPanels.js";
import { fetchSealedRunLifecycle } from "./runLifecycle.js";
import { livePendingProvenance, liveTimeline, readRunFrameSse } from "./runLiveClient.js";
import { sealedReplayTimeline } from "./spatialReplayTimeline.js";
import type { ViewerContractTrace, ViewerWorldResponse } from "./types.js";
import type { WorkspaceCatalog } from "./WorkspaceNav.js";

export const fetchJson = async <T,>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} failed with ${response.status}`);
  return response.json() as Promise<T>;
};

export const readUrlRunParam = (): string | undefined => {
  const value = new URLSearchParams(window.location.search).get("run");
  return value && value.length > 0 ? value : undefined;
};

export const writeUrlRunParam = (runId: string): void => {
  const url = new URL(window.location.href);
  if (url.searchParams.get("run") === runId) return;
  url.searchParams.set("run", runId);
  url.searchParams.delete("at");
  url.searchParams.delete("sel");
  url.searchParams.delete("portals");
  window.history.pushState({ runId }, "", url.toString());
};

export const fetchWorkspaceCatalog = (): Promise<WorkspaceCatalog> =>
  fetchJson<WorkspaceCatalog>("/api/workspace");

export interface LoadedRecordedRun {
  readonly timeline: RunTimeline;
  readonly worldTrace: ViewerContractTrace | null;
  readonly worldError: string | null;
  readonly runMeta: RunMeta | null;
}

export const fetchRecordedRun = async (runId?: string): Promise<LoadedRecordedRun> => {
  const query = runId ? `?run=${encodeURIComponent(runId)}` : "";
  const [rawTimeline, worldResult, metaResult] = await Promise.all([
    fetchJson<RunTimeline>(`/api/timeline${query}`),
    fetchJson<ViewerWorldResponse>(`/api/world${query}`).then(
      (data) => ({ ok: true as const, data }),
      (error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }),
    ),
    fetchJson<RunMeta>(`/api/run-meta${query}`).then(
      (data) => ({ ok: true as const, data }),
      () => ({ ok: false as const }),
    ),
  ]);
  const worldTrace = worldResult.ok ? worldResult.data.trace : null;
  return {
    timeline: sealedReplayTimeline(rawTimeline, worldTrace?.spatial_samples),
    worldTrace,
    worldError: worldResult.ok ? null : worldResult.error,
    runMeta: metaResult.ok ? metaResult.data : null,
  };
};

export interface LiveRunStreamCallbacks {
  readonly onTimeline: (timeline: RunTimeline) => void;
  readonly onCursor: (cursor: number) => void;
  readonly onWorldTrace: (updater: (current: ViewerContractTrace | null) => ViewerContractTrace | null) => void;
  readonly onRunMeta: (updater: (current: RunMeta | null) => RunMeta | null) => void;
  readonly onSkippedFrames: (delta: number) => void;
  readonly onSealed: (mode: "run-replay") => void;
}

export const streamLiveRun = async (
  signal: AbortSignal,
  callbacks: LiveRunStreamCallbacks,
): Promise<void> => {
  callbacks.onTimeline(liveTimeline([]));
  const [world, meta] = await Promise.all([
    fetchJson<ViewerWorldResponse>("/api/world"),
    fetchJson<RunMeta>("/api/run-meta"),
  ]);
  callbacks.onWorldTrace(() => world.trace);
  callbacks.onRunMeta(() => ({ ...meta, live: true, engineProvenance: livePendingProvenance }));
  const response = await fetch("/api/run-frames", { signal });
  if (!response.ok) throw new Error(`GET /api/run-frames failed with ${response.status}`);
  const samples: NonNullable<ViewerContractTrace["spatial_samples"]> = [];
  const timing: NonNullable<RunMeta["timing"]> = [];
  const refreshSealedLifecycle = async (): Promise<void> => {
    const lifecycle = await fetchSealedRunLifecycle();
    callbacks.onTimeline(sealedReplayTimeline(lifecycle.timeline, lifecycle.world.trace.spatial_samples));
    callbacks.onWorldTrace(() => lifecycle.world.trace);
    callbacks.onRunMeta(() => lifecycle.runMeta);
    callbacks.onSealed(lifecycle.mode);
  };
  await readRunFrameSse(response, (body) => {
    if (typeof body.skippedFrames === "number") callbacks.onSkippedFrames(body.skippedFrames);
    if (body.type === "header" && typeof body.simSecondsPerTick === "number") {
      const simSecondsPerTick = body.simSecondsPerTick;
      callbacks.onRunMeta((current) => current ? { ...current, simSecondsPerTick } : current);
      callbacks.onWorldTrace((current) => current ? { ...current, tick_duration_ms: simSecondsPerTick * 1_000 } : current);
    }
    if (body.type === "frame" && typeof body.sample === "object" && body.sample !== null) {
      const sample = body.sample as NonNullable<ViewerContractTrace["spatial_samples"]>[number];
      samples.push(sample);
      if (typeof body.timing === "object" && body.timing !== null) {
        timing.push(body.timing as NonNullable<RunMeta["timing"]>[number]);
      }
      const objectIds = new Set(samples.flatMap((entry) => (entry.objects ?? []).map((object) => object.id)));
      callbacks.onWorldTrace((current) => current ? {
        ...current,
        agents: [...objectIds].map((id) => ({ id, name: id, role: "spatial", home: "world", scope: `agent:${id}` })),
        spatial_samples: [...samples],
      } : current);
      callbacks.onRunMeta((current) => current ? { ...current, timing: [...timing] } : current);
      callbacks.onTimeline(liveTimeline(samples));
      callbacks.onCursor(samples.length - 1);
    }
    if (body.type === "sealed") void refreshSealedLifecycle();
  });
};
