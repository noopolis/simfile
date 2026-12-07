import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { build, type Metafile } from "esbuild";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import type * as BrowserEntry from "./index.js";
import { actsByTick, WALK_ACTS, WALK_SOURCE, WALK_TICKS } from "./browserWorld.test-helper.js";

const packageRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** The only source the browser entry may pull in: the pure trace engine. */
const ALLOWED_SOURCE = [
  /^src\/browser\/(index|browserWorld)\.ts$/,
  /^src\/runtime\/(clearance-deadlock|clearance-geometry|clearance-world|coarse-bodies|coarse-encounters|coarse-movement|coarse-services|crowd-detail|fidelity-handoff|fidelity-schedule|fidelity-session|foot-exit|foot-ground|foot-interest|foot-jams|foot-journey|foot-lanes|foot-right-of-way|foot-steering|foot-space|foot-traffic|foot-walker|linked-groups|private-foot|profile-rest|profile-yield|navigation-world|navigation-trip|clock|cohort-members|condition|derived-walk|dynamics-guard|goal-actors|goal-agenda|goal-engine|goal-seeker|goal-senses|goal-time|goal-types|place-spots|planner-closures|planner-graph|planner-openings|planner-search|planner-timetable|replan|route-planner|expression|generator-draws|numeric|rule-actions|scheduled-services|seeded-random|step-tick|tick-sample|trace-compile|trace-session|trip-streams|world-act)\.ts$/,
  /^src\/schema\/(access|access-semantic|actors|cohorts|cohorts-semantic|data|event-atoms|fidelity|goals|goals-semantic|identifier|instruments|meta|model|movement|navigation|parse|profiles|profiles-semantic|semantic|version|version-text|walking|map-courses|map-geojson|map-grammar|map-graph|map-joins|map-json|map-lower|map-model|map-shortest)\.ts$/,
  /^src\/kernel\/(course|duration|range|sha256|stochastic)\.ts$/,
  /^src\/ledger\/(markers|stable)\.ts$/,
  /^src\/dynamics\/(buildInput|canonicalJson|limits)\.ts$/,
  /^src\/wasm\/(clearance-bridge|clearance-step|embedded-binary|loader)\.ts$/,
  /^src\/world\/addresses\.ts$/
];

const bundleBrowserEntry = async (): Promise<{ code: string; metafile: Metafile }> => {
  const result = await build({
    absWorkingDir: packageRoot,
    entryPoints: ["src/browser/index.ts"],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "SimfileBrowser",
    target: "es2022",
    write: false,
    metafile: true,
    // Comments are dropped so the source scan below only sees code: zod mentions `import()` in a comment.
    minifyWhitespace: true,
    legalComments: "none",
    logLevel: "silent"
  });
  assert.deepEqual(result.errors, []);
  return { code: result.outputFiles[0]!.text, metafile: result.metafile };
};

/** Evaluates the bundle with web-standard globals only: no process, require, Buffer, or module. */
const loadInBrowserLikeRealm = (code: string): typeof BrowserEntry => {
  const context = vm.createContext({ TextEncoder, TextDecoder });
  vm.runInContext(`${code}\nglobalThis.__entry = SimfileBrowser;`, context);
  for (const name of ["process", "require", "Buffer", "module", "global"]) {
    assert.equal(vm.runInContext(`typeof ${name}`, context), "undefined", `${name} must not exist in the probe realm`);
  }
  return (context as { __entry: typeof BrowserEntry }).__entry;
};

describe("simfile/browser bundle probe", () => {
  it("bundles for the browser from engine modules only, with no Node builtin", async () => {
    const { code, metafile } = await bundleBrowserEntry();
    const inputs = Object.keys(metafile.inputs);
    const source = inputs.filter((input) => !input.includes("node_modules/"));
    for (const input of source) {
      assert.ok(ALLOWED_SOURCE.some((pattern) => pattern.test(input)), `unexpected module in the browser bundle: ${input}`);
    }
    const packages = new Set(inputs.filter((input) => input.includes("node_modules/"))
      .map((input) => input.split("node_modules/").at(-1)!.split("/")[0]));
    assert.deepEqual([...packages].sort(), ["yaml", "zod"]);
    for (const input of Object.values(metafile.inputs)) {
      for (const imported of input.imports) {
        assert.equal(imported.external ?? false, false, `external import ${imported.path}`);
        assert.doesNotMatch(imported.path, /^node:/);
      }
    }
    assert.doesNotMatch(code, /\brequire\(|from\s+["']node:|import\(/);
  });

  it("runs in a realm without Node globals and reproduces the native batch trace", async () => {
    const { code } = await bundleBrowserEntry();
    const entry = loadInBrowserLikeRealm(code);
    assert.deepEqual(Object.keys(entry).sort(),
      ["BROWSER_WORLD_MAX_SOURCE_CODE_UNITS", "BROWSER_WORLD_MAX_TICKS", "createBrowserWorld"]);

    const options = { runId: "bundle", seed: "seeded-walk", ticks: WALK_TICKS };
    const session = entry.createBrowserWorld(WALK_SOURCE, options);
    const grouped = actsByTick(WALK_ACTS);
    const events: string[] = [];
    const samples: string[] = [];
    const actResults: string[] = [];
    while (!session.done) {
      const step = session.step(grouped.get(session.tick));
      events.push(...step.events.map(stableStringify));
      samples.push(stableStringify(step.sample));
      actResults.push(...step.actResults.map(stableStringify));
    }
    events.push(...session.finish().map(stableStringify));

    const native = runSimfileTrace(parseSimfileSource(WALK_SOURCE).simfile, { ...options, worldActs: WALK_ACTS });
    assert.deepEqual(events, native.events.map(stableStringify));
    assert.deepEqual(samples, native.samples.map(stableStringify));
    assert.deepEqual(actResults, native.actResults.map(stableStringify));

    const wasmSession = entry.createBrowserWorld(WALK_SOURCE, { ...options, wasmCore: true });
    const wasmEvents: string[] = [];
    const wasmSamples: string[] = [];
    while (!wasmSession.done) {
      const step = wasmSession.step(grouped.get(wasmSession.tick));
      wasmEvents.push(...step.events.map(stableStringify));
      wasmSamples.push(stableStringify(step.sample));
    }
    wasmEvents.push(...wasmSession.finish().map(stableStringify));
    assert.deepEqual(wasmEvents, events);
    assert.deepEqual(wasmSamples, samples);
  });

  it("is published as the simfile/browser subpath", async () => {
    const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")) as {
      exports: Record<string, { types: string; import: string }>;
    };
    assert.deepEqual(manifest.exports["./browser"], {
      types: "./dist/browser/index.d.ts",
      import: "./dist/browser/index.js"
    });
  });
});
