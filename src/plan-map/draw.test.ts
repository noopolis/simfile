import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drawLabelPass } from "./draw.js";
import { labelPriority, type LabelSet } from "./labels.js";

/** A canvas context that records the text it is asked to fill. */
const recorder = () => {
  const filled: string[] = [];
  const ctx = new Proxy({ filled }, {
    get: (target, key) => key === "filled" ? target.filled
      : key === "fillText" ? (text: string) => target.filled.push(text)
        : () => undefined,
    set: () => true,
  });
  return ctx as unknown as CanvasRenderingContext2D & { filled: string[] };
};

const set = (entries: Array<[string, number, string]>): LabelSet => ({
  inks: new Map(entries.map(([id, , text]) => [id, { color: "#fff", font: "10px sans", spacing: "0px", text }])),
  requests: entries.map(([id, priority]) => ({ candidates: [{ angle: 0, x: 100, y: 100 }], height: 10, id, priority, width: 60 })),
});

describe("the label pass", () => {
  it("puts still and moving names through one collision pass and draws only the winners", () => {
    const ctx = recorder();
    const still = set([["street:main", labelPriority.street, "Main Street"]]);
    const moving = set([["vehicle:tram", labelPriority.vehicle, "tram-1"], ["walker:ana", labelPriority.walker, "ana"]]);
    const placed = drawLabelPass(ctx, [still, moving], { height: 200, width: 300 });
    assert.deepEqual(placed.map((p) => p.id), ["street:main"]);
    assert.deepEqual(ctx.filled, ["Main Street"]);
  });

  it("lets the selected item win over every other name", () => {
    const ctx = recorder();
    const still = set([["place:hall", labelPriority.place, "HALL"]]);
    const moving = set([["walker:ana", labelPriority.walker, "ana"]]);
    const placed = drawLabelPass(ctx, [still, moving], { height: 200, selected: "walker:ana", width: 300 });
    assert.deepEqual(placed.map((p) => p.id), ["walker:ana"]);
    assert.deepEqual(ctx.filled, ["ana"]);
  });
});
