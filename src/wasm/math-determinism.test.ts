import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { angle } from "../kernel/course.js";
import { createWasmCoreInstance } from "./index.js";

const makeRng = (initialSeed: number) => {
  let s = initialSeed >>> 0;
  const u32 = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  const f64Uniform = (scale: number): number => ((u32() / 4294967296) - 0.5) * 2 * scale;
  const f64FullExp = (): number => {
    const exp = u32() % 2046; // subnormals (0) through MAX_VALUE (2045)
    const hi = ((u32() & 1) << 31) | (exp << 20) | (u32() & 0xfffff);
    dv.setUint32(0, hi, false);
    dv.setUint32(4, u32(), false);
    return dv.getFloat64(0, false);
  };
  return { u32, f64Uniform, f64FullExp };
};

const EDGE_VALUES: readonly number[] = [
  0,
  -0,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  2.225073858507201e-308, // largest subnormal
  -2.225073858507201e-308,
  2.2250738585072014e-308, // smallest normal
  -2.2250738585072014e-308,
  1e-16,
  -1e-16,
  1e-8,
  -1e-8,
  0.5,
  -0.5,
  1,
  -1,
  Math.PI / 4,
  -Math.PI / 4,
  Math.PI / 2,
  -Math.PI / 2,
  Math.PI,
  -Math.PI,
  3 * Math.PI / 2,
  2 * Math.PI,
  -2 * Math.PI,
  100 * Math.PI,
  1e6,
  1e12,
  1e20,
  -1e20,
  1e150,
  1e308,
  -1e308,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Infinity,
  -Infinity,
  NaN
];

describe("Wasm math bit-identity against JS", () => {
  it("matches JS Math.hypot on the proven counterexample bit-for-bit", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    const dx = 17.39;
    const dy = 34.410000000000004;
    const dz = 9.23;
    const expected = Math.hypot(dx, dy, dz);
    const actual = inst.probeHypot3(dx, dy, dz);
    assert.equal(Object.is(actual, expected), true, `expected ${expected}, got ${actual}`);
  });

  it("matches JS bit-for-bit on edge values for sin, cos, hypot2, hypot3, and angle", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    for (const a of EDGE_VALUES) {
      assert.equal(Object.is(inst.probeSin(a), Math.sin(a)), true, `sin(${a})`);
      assert.equal(Object.is(inst.probeCos(a), Math.cos(a)), true, `cos(${a})`);
      for (const b of EDGE_VALUES) {
        assert.equal(Object.is(inst.probeHypot2(a, b), Math.hypot(a, b)), true, `hypot2(${a}, ${b})`);
        assert.equal(Object.is(inst.probeAngle(a, b), angle(a, b)), true, `angle(${a}, ${b})`);
      }
    }
    const tripleEdges = EDGE_VALUES.slice(0, 18);
    for (const a of tripleEdges) {
      for (const b of tripleEdges) {
        for (const c of tripleEdges) {
          assert.equal(
            Object.is(inst.probeHypot3(a, b, c), Math.hypot(a, b, c)),
            true,
            `hypot3(${a}, ${b}, ${c})`
          );
        }
      }
    }
  });

  it("matches JS bit-for-bit across 2,500,000 randomized differential checks", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    const rng = makeRng(0x51a7f00d);

    // 500,000 sin + 500,000 cos (uniform small/medium + full-exponent random)
    for (let i = 0; i < 500_000; i += 1) {
      const x = i < 300_000 ? rng.f64Uniform(100) : rng.f64FullExp();
      const rs = Math.sin(x);
      const ws: number = inst.probeSin(x);
      if (!Object.is(ws, rs)) assert.fail(`sin mismatch at i=${i} x=${x}: js=${rs} wasm=${ws}`);
      const rc = Math.cos(x);
      const wc: number = inst.probeCos(x);
      if (!Object.is(wc, rc)) assert.fail(`cos mismatch at i=${i} x=${x}: js=${rc} wasm=${wc}`);
    }

    // 500,000 hypot2
    for (let i = 0; i < 500_000; i += 1) {
      const a = i < 300_000 ? rng.f64Uniform(1000) : rng.f64FullExp();
      const b = i < 300_000 ? rng.f64Uniform(1000) : rng.f64FullExp();
      const r = Math.hypot(a, b);
      const w: number = inst.probeHypot2(a, b);
      if (!Object.is(w, r)) assert.fail(`hypot2 mismatch at i=${i} (${a}, ${b}): js=${r} wasm=${w}`);
    }

    // 500,000 hypot3
    for (let i = 0; i < 500_000; i += 1) {
      const a = i < 300_000 ? rng.f64Uniform(1000) : rng.f64FullExp();
      const b = i < 300_000 ? rng.f64Uniform(1000) : rng.f64FullExp();
      const c = i < 300_000 ? rng.f64Uniform(1000) : rng.f64FullExp();
      const r = Math.hypot(a, b, c);
      const w: number = inst.probeHypot3(a, b, c);
      if (!Object.is(w, r)) assert.fail(`hypot3 mismatch at i=${i} (${a}, ${b}, ${c}): js=${r} wasm=${w}`);
    }

    // 500,000 angleDiff
    for (let i = 0; i < 500_000; i += 1) {
      const a = i < 400_000 ? rng.f64Uniform(100) : rng.f64FullExp();
      const b = i < 400_000 ? rng.f64Uniform(100) : rng.f64FullExp();
      const r = angle(a, b);
      const w: number = inst.probeAngle(a, b);
      if (!Object.is(w, r)) assert.fail(`angle mismatch at i=${i} (${a}, ${b}): js=${r} wasm=${w}`);
    }
  });
});
