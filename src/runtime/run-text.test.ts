import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chunkText, prettyJsonParts } from "./run-text.js";

describe("run text", () => {
  it("parts join to exactly JSON.stringify(value, null, 2) and a newline", () => {
    const values: Record<string, unknown>[] = [
      { run_id: "r", samples: [{ a: [1, { b: "x\ny" }], c: null }, { d: {} }, []], snapshot_every: undefined, version: "v" },
      { empty: [], nested: { list: [1, 2] }, text: "é", none: null, holes: [undefined, 1] },
      {}
    ];
    for (const value of values) assert.equal([...prettyJsonParts(value)].join(""), `${JSON.stringify(value, null, 2)}\n`);
  });

  it("chunks reach the size before they break, and join back to the text", () => {
    const parts = ["ab", "cde", "f", "ghij", "k"];
    const chunks = [...chunkText(parts, 4)];
    assert.deepEqual(chunks, ["abcde", "fghij", "k"]);
    assert.deepEqual([...chunkText([], 4)], []);
  });
});
