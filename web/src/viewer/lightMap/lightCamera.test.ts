import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fitCamera, gridStep, panCamera, toScreen, toWorld, zoomCameraAt } from "./lightCamera.js";

const bounds = { maxX: 10, maxY: 5, minX: -10, minY: -5 };
const viewport = { height: 600, width: 1000 };
const padding = { bottom: 0, left: 0, right: 0, top: 0 };

describe("light map camera", () => {
  it("fits the world with equal axis scales and centres it", () => {
    const camera = fitCamera(bounds, viewport, padding);
    assert.equal(camera.scale, 50);
    assert.deepEqual(toScreen(camera, 0, 0), [500, 300]);
    assert.deepEqual(toScreen(camera, -10, 5), [0, 50]);
  });

  it("puts world y up on screen", () => {
    const camera = fitCamera(bounds, viewport, padding);
    assert.ok(toScreen(camera, 0, 4)[1] < toScreen(camera, 0, -4)[1]);
  });

  it("round-trips screen and world points", () => {
    const camera = fitCamera(bounds, viewport);
    const [x, y] = toWorld(camera, ...toScreen(camera, 3.25, -1.5));
    assert.ok(Math.abs(x - 3.25) < 1e-9 && Math.abs(y + 1.5) < 1e-9);
  });

  it("zooms around the pointer and keeps that world point fixed", () => {
    const camera = fitCamera(bounds, viewport, padding);
    const before = toWorld(camera, 700, 200);
    const zoomed = zoomCameraAt(camera, 700, 200, 2, camera.scale);
    assert.equal(zoomed.scale, 100);
    const after = toWorld(zoomed, 700, 200);
    assert.ok(Math.abs(before[0] - after[0]) < 1e-9 && Math.abs(before[1] - after[1]) < 1e-9);
  });

  it("bounds zoom relative to the fitted scale", () => {
    const camera = fitCamera(bounds, viewport, padding);
    assert.equal(zoomCameraAt(camera, 0, 0, 1e6, camera.scale).scale, camera.scale * 40);
    assert.equal(zoomCameraAt(camera, 0, 0, 1e-6, camera.scale).scale, camera.scale * 0.25);
  });

  it("pans in screen pixels", () => {
    const camera = fitCamera(bounds, viewport, padding);
    assert.deepEqual(toScreen(panCamera(camera, 12, -8), 0, 0), [512, 292]);
  });

  it("chooses a 1, 2, 5 grid step at least the minimum apart", () => {
    assert.equal(gridStep(50, 28), 1);
    assert.equal(gridStep(10, 28), 5);
    assert.equal(gridStep(1, 28), 50);
  });
});
