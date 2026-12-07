import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { angle } from "../kernel/course.js";
import {
  EMBEDDED_WASM_BYTES,
  EMBEDDED_WASM_SHA256,
  WASM_CORE_ABI_VERSION,
  createWasmCoreInstance,
  getEmbeddedWasmBytes,
  initWasmCore,
  resetWasmCoreCache
} from "./loader.js";

const packageRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

const collectImplFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectImplFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test-helper.ts")) {
      files.push(full);
    }
  }
  return files;
};

describe("Wasm core loader and packaging invariants", () => {
  it("matches dist/wasm/simfile-core.wasm byte-for-byte and SHA-256", async () => {
    const diskBytes = await readFile(path.join(packageRoot, "dist", "wasm", "simfile-core.wasm"));
    const embedded = getEmbeddedWasmBytes();
    assert.equal(diskBytes.byteLength, EMBEDDED_WASM_BYTES);
    assert.equal(embedded.byteLength, diskBytes.byteLength);
    assert.equal(Buffer.compare(diskBytes, embedded), 0);
    const digest = createHash("sha256").update(diskBytes).digest("hex");
    assert.equal(digest, EMBEDDED_WASM_SHA256);
  });

  it("loads from disk bytes via initWasmCore and instantiates isolated linear memories", async () => {
    resetWasmCoreCache();
    const diskBytes = await readFile(path.join(packageRoot, "dist", "wasm", "simfile-core.wasm"));
    assert.equal(await initWasmCore(diskBytes), true);
    const a = createWasmCoreInstance();
    const b = createWasmCoreInstance();
    assert.ok(a && b);
    assert.equal(a.abiVersion(), WASM_CORE_ABI_VERSION);
    assert.notEqual(a.memory, b.memory, "sessions must not share linear memory");
  });

  it("returns false cleanly when given invalid wasm bytes", async () => {
    assert.equal(await initWasmCore(new Uint8Array([0, 1, 2, 3])), false);
  });

  it("matches JS angle and hypot2 bit-for-bit, and hypot3/cos/sin within 2 ULP", () => {
    const inst = createWasmCoreInstance();
    assert.ok(inst);
    const samples = [-10, -Math.PI, -1.23456789, -0.0001, 0, 0.0001, 0.7853981633974483, Math.PI, 4.71238898, 12.345];
    for (const a of samples) {
      for (const b of samples) {
        assert.equal(inst.probeAngle(a, b), angle(a, b));
        assert.equal(inst.probeHypot2(a, b), Math.hypot(a, b));
        assert.ok(Math.abs(inst.probeHypot3(a, b, a - b) - Math.hypot(a, b, a - b)) <= 1e-14);
      }
      assert.ok(Math.abs(inst.probeCos(a) - Math.cos(a)) <= 1e-15);
      assert.ok(Math.abs(inst.probeSin(a) - Math.sin(a)) <= 1e-15);
    }
  });

  it("contains no timers or wall-clock calls in src/wasm, src/runtime, or src/browser implementation files", async () => {
    const timerPattern = /\b(?:setTimeout|setInterval|clearTimeout|clearInterval|Date\.now|performance\.now)\b/u;
    for (const folder of ["src/wasm", "src/runtime", "src/browser"]) {
      const files = await collectImplFiles(path.join(packageRoot, folder));
      for (const file of files) {
        const text = await readFile(file, "utf8");
        const stripped = text
          .replace(/\/\*[\s\S]*?\*\//gu, "")
          .replace(/\/\/[^\n]*/gu, "");
        assert.doesNotMatch(stripped, timerPattern, `timer or wall-clock call found in ${path.relative(packageRoot, file)}`);
      }
    }
  });
});
