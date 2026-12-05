import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { crisp, fitMapView, labelSize, mapToScreen, scaleBarFor, screenToMap } from "./projection.js";

describe("plan projection", () => {
  it("fits the bounds inside the padding, centred, with north up", () => {
    const view = fitMapView({ maxX: 100, maxY: 50, minX: 0, minY: 0 }, 420, 220, 10);
    assert.equal(view.scale, 4);
    assert.deepEqual(mapToScreen(view, 0, 0), [10, 10]);
    assert.deepEqual(mapToScreen(view, 100, 50), [410, 210]);
    const [, top] = mapToScreen(view, 50, 0);
    const [, bottom] = mapToScreen(view, 50, 50);
    assert.ok(top < bottom, "plan y grows down the screen");
  });

  it("keeps the short side centred when the aspect differs", () => {
    const view = fitMapView({ maxX: 10, maxY: 10, minX: 0, minY: 0 }, 300, 100, 0);
    assert.equal(view.scale, 10);
    assert.deepEqual(mapToScreen(view, 5, 5), [150, 50]);
  });

  it("round-trips between plan metres and screen pixels", () => {
    const view = { ox: 13.5, oy: -7, scale: 3.25 };
    const [sx, sy] = mapToScreen(view, 42.5, 17);
    const [x, y] = screenToMap(view, sx, sy);
    assert.ok(Math.abs(x - 42.5) < 1e-9 && Math.abs(y - 17) < 1e-9);
  });

  it("snaps odd-width hairlines to pixel centres at any device ratio", () => {
    assert.equal(crisp(10.2, 1), 10.5);
    assert.equal(crisp(10.2, 2), 10);
    assert.equal(crisp(10.2, 2, 1.5), 10.25);
    assert.equal(crisp(10.2, 1, 2), 10);
  });

  it("chooses a 1, 2 or 5 scale bar that fits", () => {
    assert.deepEqual(scaleBarFor({ ox: 0, oy: 0, scale: 5 }, 120), { label: "20 m", metres: 20, px: 100 });
    assert.deepEqual(scaleBarFor({ ox: 0, oy: 0, scale: 0.05 }, 120), { label: "2 km", metres: 2000, px: 100 });
    assert.equal(scaleBarFor({ ox: 0, oy: 0, scale: 300 }, 100).label, "20 cm");
  });

  it("grows labels gently with the zoom, within limits", () => {
    assert.equal(labelSize(5, 10), 10);
    assert.ok(labelSize(20, 10) > 10 && labelSize(20, 10) <= 14.5);
    assert.equal(labelSize(0.01, 10), 8.2);
  });
});
