import { open } from "node:fs/promises";

import { ledgerLines } from "./run-record-build.js";
import { chunkText, prettyJsonParts } from "./run-text.js";
import type { RuntimeTraceEvent } from "./types.js";

/** Writes text parts to a file in pieces of about a megabyte, so no artifact is held whole as one string. */
export const writeParts = async (path: string, parts: Iterable<string>): Promise<void> => {
  const file = await open(path, "w");
  try {
    for (const piece of chunkText(parts)) await file.write(piece, null, "utf8");
  } finally {
    await file.close();
  }
};

/**
 * Writes the ledger one canonical line at a time, validating each line as it goes (envelope,
 * per-stream seq, causes already written), exactly as reading the whole file back would.
 */
export const writeLedgerJsonl = async (path: string, events: readonly RuntimeTraceEvent[], runId: string): Promise<number> => {
  let bytes = 0;
  const counted = function* (): Generator<string> {
    for (const line of ledgerLines(events, runId)) {
      bytes += Buffer.byteLength(line);
      yield line;
    }
  };
  await writeParts(path, counted());
  return bytes;
};

/** Writes `JSON.stringify(value, null, 2)` and a newline, byte for byte, without building the whole text. */
export const writePrettyJson = (path: string, value: Record<string, unknown>): Promise<void> =>
  writeParts(path, prettyJsonParts(value));
