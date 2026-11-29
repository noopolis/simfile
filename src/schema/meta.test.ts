import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "./parse.js";

const baseClock = `
clock:
  seed: meta-test
  tick: 1s
  phases:
    day: "09:00"
`;

describe("simfile meta block", () => {
  it("accepts meta.name, meta.title, and meta.description without a top-level name", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.1"
meta:
  name: vicsek-1995
  title: Vicsek Flocking
  description: Self-driven particles align with nearby neighbors.
${baseClock}
`, { path: "Simfile" });

    assert.equal(simfile.name, "vicsek-1995");
    assert.equal(simfile.meta?.name, "vicsek-1995");
    assert.equal(simfile.meta?.title, "Vicsek Flocking");
    assert.equal(simfile.meta?.description, "Self-driven particles align with nearby neighbors.");
  });

  it("keeps top-level name compatible alongside meta title and description", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.1"
name: vicsek-1995
meta:
  title: Vicsek Flocking
  description: Flocking with angular noise.
${baseClock}
`, { path: "Simfile" });

    assert.equal(simfile.name, "vicsek-1995");
    assert.equal(simfile.meta?.title, "Vicsek Flocking");
  });

  it("rejects mismatched top-level name and meta.name", () => {
    assert.throws(() => parseSimfileSource(`
simfile_version: "0.1"
name: alpha-world
meta:
  name: beta-world
${baseClock}
`, { path: "Simfile" }), /top-level name and meta\.name must match/);
  });

  it("rejects Simfiles missing both top-level name and meta.name", () => {
    assert.throws(() => parseSimfileSource(`
simfile_version: "0.1"
meta:
  title: Nameless World
${baseClock}
`, { path: "Simfile" }), /expected name or meta\.name/);
  });
});
