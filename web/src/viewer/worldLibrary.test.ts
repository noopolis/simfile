import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ViewerNode } from "./types.js";
import { buildWorldLibrary } from "./worldLibrary.js";

const node = (id: string, kind: ViewerNode["kind"], value = ""): ViewerNode => ({
  camera: [0.5, 0.5], colorRole: "room", detail: "", id, kind, label: id, scale: 1,
  scene: [0, 0, 0], scope: `${kind}:${id}`, subtitle: `${kind} row`, value, x: 0, y: 0,
});

describe("world library", () => {
  it("groups places, agents and signals in that order and skips empty groups", () => {
    const library = buildWorldLibrary([node("ana", "agent"), node("oak", "room", "room"), node("bustle", "variable", "0.4")]);
    assert.deepEqual(library.map((group) => [group.label, group.rows.map((row) => row.id)]), [
      ["Places", ["oak"]],
      ["Agents", ["ana"]],
      ["Signals", ["bustle"]],
    ]);
    assert.equal(library[2]!.rows[0]!.meta, "0.4");
    assert.equal(library[0]!.rows[0]!.meta, undefined);
    assert.equal(library[1]!.rows[0]!.search, "agent:ana agent");
  });
});
