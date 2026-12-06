import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { writePrettyJson } from "./run-writer.js";

describe("run writer", () => {
  it("streams exactly the text JSON.stringify(value, null, 2) gives", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-writer-"));
    try {
      const values: Record<string, unknown>[] = [
        { run_id: "r", samples: [{ a: [1, { b: "x\ny" }], c: null }, { d: {} }, []], snapshot_every: undefined, version: "v" },
        { empty: [], nested: { list: [1, 2] }, text: "é", none: null },
        {}
      ];
      for (const [i, value] of values.entries()) {
        const file = path.join(dir, `${i}.json`);
        await writePrettyJson(file, value);
        assert.equal(await readFile(file, "utf8"), `${JSON.stringify(value, null, 2)}\n`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
