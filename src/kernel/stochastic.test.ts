import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drawExponential, drawNormal, drawUniform, drawUnit, normalQuantile } from "./stochastic.js";

describe("drawUniform", () => {
  it("is deterministic for the same input tuple", () => {
    const value1 = drawUniform({
      runSeed: "seed-a",
      generatorId: "g-01",
      tick: 12,
      drawIndex: 0,
      min: -1,
      max: 1
    });
    const value2 = drawUniform({
      runSeed: "seed-a",
      generatorId: "g-01",
      tick: 12,
      drawIndex: 0,
      min: -1,
      max: 1
    });
    assert.equal(value1, value2);
  });

  it("produces different values when drawIndex changes", () => {
    const value1 = drawUniform({
      runSeed: "seed-a",
      generatorId: "g-01",
      tick: 12,
      drawIndex: 0,
      min: 0,
      max: 10
    });
    const value2 = drawUniform({
      runSeed: "seed-a",
      generatorId: "g-01",
      tick: 12,
      drawIndex: 1,
      min: 0,
      max: 10
    });
    assert.ok(value1 !== value2);
  });

  it("validates distribution bounds", () => {
    assert.throws(() => drawUniform({
      runSeed: "seed-a",
      generatorId: "g-01",
      tick: 1,
      drawIndex: 0,
      min: 5,
      max: 2
    }), /max must be >= min/);
  });
});

describe("drawUniform host parity", () => {
  it("derives the same unit sample node:crypto derives", async () => {
    const { createHash } = await import("node:crypto");
    for (let tick = 0; tick < 64; tick += 1) {
      const digest = createHash("sha256").update(`seed-a:g-01:${tick}:0`, "utf8").digest();
      const expected = Number(digest.readBigUInt64BE(0) >> 11n) / 2 ** 53;
      assert.equal(drawUniform({ runSeed: " seed-a ", generatorId: "g-01", tick, drawIndex: 0, min: 0, max: 1 }), expected);
    }
  });
});

describe("normal and exponential draws", () => {
  const stream = (tick: number) => ({ runSeed: "seed-a", generatorId: "g-02", tick, drawIndex: 0 });
  const moments = (values: number[]) => {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return { mean, deviation: Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) };
  };

  it("maps probabilities to standard normal quantiles", () => {
    assert.equal(normalQuantile(0.5), 0);
    assert.ok(Math.abs(normalQuantile(0.975) - 1.959964) < 1e-6);
    assert.ok(Math.abs(normalQuantile(0.01) + 2.326348) < 1e-6);
    assert.ok(Number.isFinite(normalQuantile(0)) && Number.isFinite(normalQuantile(1)));
  });

  it("draws the declared mean and deviation from the seeded stream", () => {
    const normal = moments(Array.from({ length: 20000 }, (_, tick) => drawNormal(stream(tick), 3, 2)));
    assert.ok(Math.abs(normal.mean - 3) < 0.05 && Math.abs(normal.deviation - 2) < 0.05);
    const exponential = moments(Array.from({ length: 20000 }, (_, tick) => drawExponential(stream(tick), 4)));
    assert.ok(Math.abs(exponential.mean - 4) < 0.15 && Math.abs(exponential.deviation - 4) < 0.2);
    assert.equal(drawNormal(stream(7), 1, 5), drawNormal(stream(7), 1, 5));
    assert.equal(drawExponential(stream(7), 0), 0);
    assert.equal(drawNormal(stream(7), 1, -1), 1);
    assert.equal(drawUnit(stream(7)), drawUniform({ ...stream(7), min: 0, max: 1 }));
  });
});
