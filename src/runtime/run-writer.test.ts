import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { prettyJsonParts, StreamedArray } from "./run-text.js";
import { fileSpools, writeRecordFile, type FileSpool } from "./run-writer.js";

describe("run writer", () => {
  it("writes exactly the text JSON.stringify(value, null, 2) gives, top-level arrays streamed through spools", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-writer-"));
    try {
      const spool = fileSpools(dir);
      const values: Record<string, unknown>[] = [
        { run_id: "r", samples: [{ a: [1, { b: "x\ny" }], c: null }, { d: {} }, []], snapshot_every: undefined, version: "v" },
        { empty: [], nested: { list: [1, 2] }, text: "é", none: null, one: ["only"] },
        {}
      ];
      for (const [i, value] of values.entries()) {
        // Every non-empty top-level array goes element by element into its own spool, as a stepping run writes it.
        const streamed = Object.fromEntries(Object.entries(value).map(([key, item]) => {
          if (!Array.isArray(item)) return [key, item];
          const array = new StreamedArray(spool());
          for (const element of item) array.push(element);
          array.close();
          return [key, array];
        }));
        const file = writeRecordFile(dir, { path: `${i}.json`, parts: [...prettyJsonParts<FileSpool>(streamed)] });
        assert.equal(await readFile(file, "utf8"), `${JSON.stringify(value, null, 2)}\n`);
      }
      assert.deepEqual((await readdir(dir)).sort(), ["0.json", "1.json", "2.json"], "every scratch spool is gone");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
