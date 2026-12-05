import type { IncomingMessage } from "node:http";

const playbackDiagnosticKeys = new Set([
  "active",
  "callbackFps",
  "domNodes",
  "gapsOver100Ms",
  "longFrames",
  "mapDrawP95Ms",
  "mapDraws",
  "maxFrameGapMs",
  "observedSpeed",
  "positionFps",
  "simulatedElapsedMs",
  "targetSpeed",
  "tick",
  "usedJsHeapBytes",
  "wallElapsedMs",
]);
const playbackDiagnosticsMaxBytes = 4_096;

export const readPlaybackDiagnostics = async (
  req: IncomingMessage,
): Promise<Record<string, number | boolean>> => {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > playbackDiagnosticsMaxBytes) {
      throw new TypeError("playback diagnostics body is too large");
    }
    chunks.push(buffer);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("playback diagnostics must be an object");
  }
  const output: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!playbackDiagnosticKeys.has(key)) continue;
    if (typeof value === "boolean") {
      output[key] = value;
      continue;
    }
    if (
      typeof value === "number"
      && Number.isFinite(value)
      && Math.abs(value) <= 1e9
    ) {
      output[key] = value;
    }
  }
  return output;
};
