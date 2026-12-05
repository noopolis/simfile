import type { SpatialPlaybackState } from "./spatialPlayback.js";
import { mapDrawPerf } from "./lightMap/index.js";

const diagnosticsPublishMs = 500;

export interface PlaybackDiagnosticsSnapshot {
  callbackFps: number;
  gapsOver100Ms: number;
  longFrames: number;
  mapDrawP95Ms: number;
  mapDraws: number;
  maxFrameGapMs: number;
  observedSpeed: number;
  wallElapsedMs: number;
}

export interface PlaybackProbe {
  frameCount: number;
  gapsOver100Ms: number;
  lastPublishedAtMs: number;
  longFrames: number;
  mapDrawStart: number;
  maxFrameGapMs: number;
  startTick: number;
  startedAtMs: number;
}

interface PlaybackInstrumentationGlobal {
  __SIMFILE_PLAYBACK_DIAGNOSTICS__?: Record<string, number | boolean>;
}

export function recordPlaybackDiagnostics(
  probeRef: { current: PlaybackProbe | null },
  prior: SpatialPlaybackState,
  next: SpatialPlaybackState,
  now: number,
  elapsedMs: number,
  tickDurationMs: number,
  targetSpeed: number,
): PlaybackDiagnosticsSnapshot | null {
  const instrumentation = globalThis as typeof globalThis & PlaybackInstrumentationGlobal;
  const shared = instrumentation.__SIMFILE_PLAYBACK_DIAGNOSTICS__ ??= {};
  const perf = mapDrawPerf();
  let probe = probeRef.current;
  if (probe === null) {
    probe = {
      frameCount: 0,
      gapsOver100Ms: 0,
      lastPublishedAtMs: now,
      longFrames: 0,
      mapDrawStart: perf.draws,
      maxFrameGapMs: 0,
      startTick: prior.tick,
      startedAtMs: now,
    };
    probeRef.current = probe;
  }
  if (elapsedMs > 0) {
    probe.frameCount += 1;
    probe.maxFrameGapMs = Math.max(probe.maxFrameGapMs, elapsedMs);
    if (elapsedMs > 34) probe.longFrames += 1;
    if (elapsedMs > 100) probe.gapsOver100Ms += 1;
  }
  const wallElapsedMs = Math.max(0, now - probe.startedAtMs);
  const simulatedElapsedMs = Math.max(0, next.tick - probe.startTick) * tickDurationMs;
  const mapDraws = Math.max(0, perf.draws - probe.mapDrawStart);
  const recentDraws = perf.drawMs.slice(-Math.min(perf.drawMs.length, mapDraws));
  const snapshot: PlaybackDiagnosticsSnapshot = {
    callbackFps: wallElapsedMs > 0 ? probe.frameCount * 1_000 / wallElapsedMs : 0,
    gapsOver100Ms: probe.gapsOver100Ms,
    longFrames: probe.longFrames,
    mapDrawP95Ms: percentile(recentDraws, 0.95),
    mapDraws,
    maxFrameGapMs: probe.maxFrameGapMs,
    observedSpeed: wallElapsedMs > 0 ? simulatedElapsedMs / wallElapsedMs : targetSpeed,
    wallElapsedMs,
  };
  Object.assign(shared, {
    active: next.playing,
    callbackFps: snapshot.callbackFps,
    domNodes: domNodeCount(),
    gapsOver100Ms: snapshot.gapsOver100Ms,
    longFrames: snapshot.longFrames,
    mapDrawP95Ms: snapshot.mapDrawP95Ms,
    mapDraws: snapshot.mapDraws,
    maxFrameGapMs: snapshot.maxFrameGapMs,
    observedSpeed: snapshot.observedSpeed,
    positionFps: wallElapsedMs > 0 ? mapDraws * 1_000 / wallElapsedMs : 0,
    simulatedElapsedMs,
    targetSpeed,
    tick: next.tick,
    usedJsHeapBytes: usedJsHeapBytes(),
    wallElapsedMs,
  });
  if (now - probe.lastPublishedAtMs < diagnosticsPublishMs && next.playing) {
    return null;
  }
  probe.lastPublishedAtMs = now;
  return snapshot;
}

export function publishPlaybackDiagnostics(): void {
  const instrumentation = globalThis as typeof globalThis & PlaybackInstrumentationGlobal;
  const body = instrumentation.__SIMFILE_PLAYBACK_DIAGNOSTICS__;
  if (!body || typeof fetch !== "function") return;
  void fetch("/api/playback-diagnostics", {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    method: "POST",
  }).catch(() => undefined);
}

function percentile(values: readonly number[], quantile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * quantile) - 1),
  )]!;
}

function domNodeCount(): number {
  return typeof document === "undefined"
    ? 0
    : document.getElementsByTagName("*").length;
}

function usedJsHeapBytes(): number {
  const memory = (performance as Performance & {
    memory?: { usedJSHeapSize?: number };
  }).memory;
  return Number(memory?.usedJSHeapSize ?? 0);
}
