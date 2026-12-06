import { open } from "node:fs/promises";

import { stableStringify } from "../ledger/stable.js";
import { createCanonicalLedgerEventValidator } from "../ledger/validation.js";
import type { RuntimeTraceEvent } from "./types.js";

const CHUNK = 1 << 20;

/** Appends text to a file in chunks of about a megabyte, so no artifact is held whole as one string. */
const chunked = async (path: string, write: (push: (text: string) => Promise<void>) => Promise<void>): Promise<void> => {
  const file = await open(path, "w");
  try {
    let buffer = "";
    await write(async (text) => {
      buffer += text;
      if (buffer.length >= CHUNK) {
        await file.write(buffer, null, "utf8");
        buffer = "";
      }
    });
    if (buffer) await file.write(buffer, null, "utf8");
  } finally {
    await file.close();
  }
};

/**
 * Writes the ledger one canonical line at a time, validating each line as it goes (envelope,
 * per-stream seq, causes already written), exactly as reading the whole file back would.
 */
export const writeLedgerJsonl = async (path: string, events: readonly RuntimeTraceEvent[], runId: string): Promise<number> => {
  const validator = createCanonicalLedgerEventValidator({ runId });
  let bytes = 0;
  await chunked(path, async (push) => {
    for (const event of events) {
      const line = stableStringify(event);
      validator.validate(JSON.parse(line) as unknown);
      bytes += Buffer.byteLength(line) + 1;
      await push(`${line}\n`);
    }
  });
  return bytes;
};

/**
 * Writes `JSON.stringify(value, null, 2)` and a newline, byte for byte, streaming each element of
 * the object's top-level arrays instead of building the whole text.
 */
export const writePrettyJson = async (path: string, value: Record<string, unknown>): Promise<void> => {
  const nested = (item: unknown, indent: string) => JSON.stringify(item, null, 2).replace(/\n/gu, `\n${indent}`);
  await chunked(path, async (push) => {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined && typeof item !== "function");
    if (entries.length === 0) return push("{}\n");
    await push("{\n");
    for (const [index, [key, item]] of entries.entries()) {
      await push(`  ${JSON.stringify(key)}: `);
      if (Array.isArray(item) && item.length > 0) {
        await push("[\n");
        for (const [at, element] of item.entries()) await push(`    ${element === undefined ? "null" : nested(element, "    ")}${at < item.length - 1 ? "," : ""}\n`);
        await push("  ]");
      } else await push(nested(item, "  "));
      await push(index < entries.length - 1 ? ",\n" : "\n");
    }
    await push("}\n");
  });
};
