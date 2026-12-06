import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { causeGapNote, causeTree, flattenCauseTree } from "./causeTree.js";

interface Ev { readonly id: string; readonly causes?: string[] }
const world = (...events: Ev[]): ReadonlyMap<string, Ev> => new Map(events.map((event) => [event.id, event]));
const causesOf = (event: Ev) => event.causes;
const ids = (root: ReturnType<typeof causeTree<Ev>>) => flattenCauseTree(root).map(({ depth, node }) => `${depth}:${node.id}`);

describe("cause tree", () => {
  it("follows every sibling cause, not only the first", () => {
    const left = { causes: ["rule", "answer", "clock"], id: "left" };
    const byId = world(left, { causes: ["clock"], id: "rule" }, { id: "answer" }, { id: "clock" });
    const root = causeTree(left, "left", byId, causesOf);
    assert.deepEqual(ids(root), ["0:left", "1:rule", "2:clock", "1:answer"]);
    assert.deepEqual(root.children.map((child) => child.id), ["rule", "answer"]);
  });

  it("visits each event once, ends loops, and walks depth first", () => {
    const a = { causes: ["b", "c"], id: "a" };
    const byId = world(a, { causes: ["d"], id: "b" }, { causes: ["d", "a"], id: "c" }, { id: "d" });
    assert.deepEqual(ids(causeTree(a, "a", byId, causesOf)), ["0:a", "1:b", "2:d", "1:c"]);
  });

  it("marks causes the record does not contain as withheld", () => {
    const a = { causes: ["b", "gone", "gone-too"], id: "a" };
    const root = causeTree(a, "a", world(a, { id: "b" }), causesOf);
    assert.equal(root.withheld, 2);
    assert.equal(causeGapNote(root), "2 causes not in the record");
  });

  it("marks branches cut by the depth or size limit as truncated", () => {
    const a = { causes: ["b"], id: "a" };
    const byId = world(a, { causes: ["c"], id: "b" }, { causes: ["d"], id: "c" }, { id: "d" });
    const shallow = causeTree(a, "a", byId, causesOf, { maxDepth: 2 });
    assert.deepEqual(ids(shallow), ["0:a", "1:b", "2:c"]);
    assert.equal(flattenCauseTree(shallow).at(-1)!.node.truncated, 1);
    const wide = { causes: ["x", "y", "z"], id: "w" };
    const capped = causeTree(wide, "w", world(wide, { id: "x" }, { id: "y" }, { id: "z" }), causesOf, { maxNodes: 3 });
    assert.equal(capped.children.length, 2);
    assert.equal(causeGapNote(capped), "1 more cause not followed");
  });
});
