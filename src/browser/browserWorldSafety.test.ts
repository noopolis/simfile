import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import {
  BROWSER_WORLD_MAX_SOURCE_CODE_UNITS,
  BROWSER_WORLD_MAX_TICKS,
  createBrowserWorld,
  type BrowserWorldOptions
} from "./browserWorld.js";
import { parseSimfileSource } from "../schema/parse.js";
import { WALK_SOURCE } from "./browserWorld.test-helper.js";

const options = (overrides: Record<string, unknown> = {}): BrowserWorldOptions =>
  ({ runId: "safety", ticks: 2, ...overrides }) as unknown as BrowserWorldOptions;

describe("browser world native validation", () => {
  it("refuses a Simfile that declares a dynamics module instead of running it as browser code", async () => {
    const source = await readFile(new URL("../../fixtures/sims/public-dynamics-contract/Simfile", import.meta.url), "utf8");
    assert.throws(() => createBrowserWorld(source, options()),
      /simfile\/browser cannot execute the declared dynamics module/);
  });

  it("rejects source the native schema rejects", () => {
    assert.throws(() => createBrowserWorld("name: missing-version", options()));
    assert.throws(() => createBrowserWorld(WALK_SOURCE.replace("range: 0..100", "range: nope"), options()));
    assert.throws(() => createBrowserWorld(WALK_SOURCE.replace("tick: 1s", "tick: soon"), options()));
    assert.throws(() => createBrowserWorld(`${WALK_SOURCE}\nunknown_top_level_key: true\n`, options()));
    assert.throws(() => createBrowserWorld("clock: [unterminated", options()));
  });

  it("rejects semantic errors the native validator rejects", () => {
    assert.throws(() => createBrowserWorld(WALK_SOURCE.replace("variable: drift, uniform", "variable: missing, uniform"), options()),
      /generator wander references unknown variable missing/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE.replace("drift is {drift}", "drift is {missing}"), options()),
      /placeholder references unknown variable missing/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE.replace("when: { phase: late }", "when: { phase: never }"), options()),
      /references unknown phase never/);
  });

  it("rejects malformed source and options before parsing", () => {
    assert.throws(() => createBrowserWorld(42 as unknown as string, options()), /source must be Simfile YAML text/);
    assert.throws(() => createBrowserWorld(" ".repeat(BROWSER_WORLD_MAX_SOURCE_CODE_UNITS + 1), options()), /exceeds/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE, null as unknown as BrowserWorldOptions), /options must be an object/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE, options({ runId: "" })), /runId/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE, options({ runId: 7 })), /runId/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE, options({ seed: "" })), /seed/);
    assert.throws(() => createBrowserWorld(WALK_SOURCE, options({ precision: 2 })), /unknown key "precision"/);
    for (const ticks of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", BROWSER_WORLD_MAX_TICKS + 1]) {
      assert.throws(() => createBrowserWorld(WALK_SOURCE, options({ ticks })), /ticks/);
    }
  });

  it("accepts a zero-tick run that is closed from the start", () => {
    const session = createBrowserWorld(WALK_SOURCE, options({ ticks: 0 }));
    assert.equal(session.done, true);
    assert.throws(() => session.step(), /run closed/);
    assert.deepEqual(session.finish(), []);
  });

  it("surfaces native semantic warnings exactly as the native parser reports them", () => {
    assert.deepEqual([...createBrowserWorld(WALK_SOURCE, options()).warnings], parseSimfileSource(WALK_SOURCE).warnings);
    const source = WALK_SOURCE.replace("to: archive, travel_ticks: 2", "to: nowhere, travel_ticks: 2");
    const session = createBrowserWorld(source, options());
    assert.deepEqual([...session.warnings], parseSimfileSource(source).warnings);
    assert.ok(session.warnings.includes('route "stairs" to references unknown place nowhere'));
    assert.ok(Object.isFrozen(session.warnings));
  });
});
