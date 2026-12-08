import { readFile } from "node:fs/promises";

export const NOOPOLIS_WORLD_LIVE_FRAME_VERSION = "noopolis.world-live-frame.v1";

/** Run-relative path of the optional live frame stream (staging and sealed). */
export const NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH = "raw/noopolis-world-live-frames.jsonl";

export interface NoopolisWorldLiveFrameLine {
  version: typeof NOOPOLIS_WORLD_LIVE_FRAME_VERSION;
  tick: number;
  frame: Record<string, unknown>;
}

export interface NoopolisWorldLiveFramesFrom {
  lines: NoopolisWorldLiveFrameLine[];
  nextOffsetBytes: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseNoopolisWorldLiveFrameLine = (
  value: unknown,
): NoopolisWorldLiveFrameLine | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.version !== NOOPOLIS_WORLD_LIVE_FRAME_VERSION) return undefined;
  if (typeof value.tick !== "number" || !Number.isInteger(value.tick)) return undefined;
  if (!isRecord(value.frame)) return undefined;
  return { version: NOOPOLIS_WORLD_LIVE_FRAME_VERSION, tick: value.tick, frame: value.frame };
};

/**
 * Parses a JSONL buffer starting at `offsetBytes`. Complete lines that are
 * malformed or of another shape are skipped; a torn final line (no newline and
 * not yet valid JSON) is left unconsumed so a later poll can finish it.
 */
export const parseNoopolisWorldLiveFrames = (
  bytes: Buffer,
  offsetBytes: number,
): NoopolisWorldLiveFramesFrom => {
  const start = Math.max(0, Math.min(offsetBytes, bytes.length));
  const lines: NoopolisWorldLiveFrameLine[] = [];
  let cursor = start;
  while (cursor < bytes.length) {
    const newline = bytes.indexOf(0x0a, cursor);
    const end = newline < 0 ? bytes.length : newline;
    const text = bytes.subarray(cursor, end).toString("utf8");
    if (text.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        if (newline < 0) break;
        cursor = end + 1;
        continue;
      }
      const line = parseNoopolisWorldLiveFrameLine(parsed);
      if (line !== undefined) lines.push(line);
    }
    cursor = newline < 0 ? end : end + 1;
  }
  return { lines, nextOffsetBytes: cursor };
};

export const readNoopolisWorldLiveFramesFrom = async (
  path: string,
  offsetBytes: number,
): Promise<NoopolisWorldLiveFramesFrom> => {
  const bytes = await readFile(path).catch(() => null);
  if (bytes === null) return { lines: [], nextOffsetBytes: offsetBytes };
  return parseNoopolisWorldLiveFrames(bytes, offsetBytes);
};
