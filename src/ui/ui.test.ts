import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DistributionBars,
  Field2D,
  Grid2D,
  GridLayout,
  NetworkGraph,
  SIMFILE_UI_CSS,
  SIMFILE_UI_ICONS,
  SIMFILE_UI_TOKENS,
  SeriesPlot,
  SplitView,
  computeControlSignature,
  computeGridCells,
  computeSplitSizes,
  createHudHost,
  ensureSimfileUiStyles,
  formatMetricValue,
} from "./index.js";

const UI_DIR = path.dirname(fileURLToPath(import.meta.url));

test("simfile/ui exports all domain-agnostic primitives and tokens", () => {
  assert.equal(typeof Field2D, "function");
  assert.equal(typeof Grid2D, "function");
  assert.equal(typeof SeriesPlot, "function");
  assert.equal(typeof DistributionBars, "function");
  assert.equal(typeof NetworkGraph, "function");
  assert.equal(typeof SplitView, "function");
  assert.equal(typeof GridLayout, "function");
  assert.equal(typeof createHudHost, "function");
  assert.equal(typeof ensureSimfileUiStyles, "function");
  assert.equal(SIMFILE_UI_TOKENS.sceneBg, "#0c1018");
  assert.ok(SIMFILE_UI_CSS.includes(".sf-hud"));
  assert.ok(SIMFILE_UI_ICONS.fit.includes("<svg"));
});

test("simfile/ui runtime modules remain browser-safe with zero node:* or React imports", () => {
  const sourceFiles = fs
    .readdirSync(UI_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(sourceFiles.length >= 9);
  for (const file of sourceFiles) {
    const text = fs.readFileSync(path.join(UI_DIR, file), "utf8");
    assert.ok(!/from\s+["']node:/.test(text), `${file} must not import node:* modules`);
    assert.ok(!/from\s+["']react["']/.test(text), `${file} must remain framework-agnostic (no React import)`);
    assert.ok(text.split("\n").length <= 400, `${file} must stay under 400 lines`);
  }
});

test("layout math computes responsive SplitView and GridLayout cell dimensions cleanly", () => {
  const wide = computeSplitSizes({ width: 1000, height: 600 }, 0.5, 760);
  assert.equal(wide.stacked, false);
  assert.deepEqual(wide.primary, { width: 500, height: 600 });
  assert.deepEqual(wide.secondary, { width: 500, height: 600 });

  const narrow = computeSplitSizes({ width: 600, height: 600 }, 0.5, 760);
  assert.equal(narrow.stacked, true);
  assert.deepEqual(narrow.primary, { width: 600, height: 300 });
  assert.deepEqual(narrow.secondary, { width: 600, height: 300 });

  const grid = computeGridCells({ width: 1000, height: 600 }, 4, 2, 300);
  assert.equal(grid.cols, 2);
  assert.equal(grid.rows, 2);
  assert.deepEqual(grid.cellSize, { width: 500, height: 300 });
});

test("HUD control signature ignores callback identity and detects state changes", () => {
  const sigA = computeControlSignature([
    { kind: "toggle", id: "rings", label: "Sense rings", checked: true, onChange: () => {} },
  ]);
  const sigB = computeControlSignature([
    { kind: "toggle", id: "rings", label: "Sense rings", checked: true, onChange: () => {} },
  ]);
  const sigC = computeControlSignature([
    { kind: "toggle", id: "rings", label: "Sense rings", checked: false, onChange: () => {} },
  ]);
  assert.equal(sigA, sigB);
  assert.notEqual(sigA, sigC);
  assert.equal(formatMetricValue(0.50912, 3), "0.509");
  assert.equal(formatMetricValue(42), "42");
});
