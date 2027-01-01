import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemorySpool, prettyJsonParts, StreamedArray } from "./run-text.js";

describe("run text", () => {
  it("parts join to exactly JSON.stringify(value, null, 2) and a newline", () => {
    const values: Record<string, unknown>[] = [
      { run_id: "r", samples: [{ a: [1, { b: "x\ny" }], c: null }, { d: {} }, []], snapshot_every: undefined, version: "v" },
      { empty: [], nested: { list: [1, 2] }, text: "é", none: null, holes: [undefined, 1] },
      {}
    ];
    for (const value of values) assert.equal([...prettyJsonParts(value)].join(""), `${JSON.stringify(value, null, 2)}\n`);
  });

  it("an array streamed element by element into a spool prints as the whole array does", () => {
    for (const items of [[], [{ a: 1 }], [{ a: [1, { b: "x\ny" }] }, undefined, [], "é"]]) {
      const array = new StreamedArray(new MemorySpool());
      for (const item of items) array.push(item);
      array.close();
      const text = [...prettyJsonParts<MemorySpool>({ run_id: "r", samples: array, version: "v" })]
        .map((part) => typeof part === "string" ? part : part.pieces().join("")).join("");
      assert.equal(text, `${JSON.stringify({ run_id: "r", samples: items, version: "v" }, null, 2)}\n`);
    }
  });
});
