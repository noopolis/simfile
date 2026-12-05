import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadTramStreet } from "../schema/map.test-helper.js";
import { parseSimfileSource, readSimfileStreetNames } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { buildViewerPlan, buildViewerPlanSamples, thinTrail } from "./viewer-plan.js";

const load = async () => {
  const { files, source } = await loadTramStreet();
  const { simfile } = parseSimfileSource(source, { files });
  return { simfile, trace: runSimfileTrace(simfile, { runId: "plan", seed: "tram-street-1", ticks: 40 }) };
};

describe("viewer plan", () => {
  it("carries the street names the map file gives, and none when given none", async () => {
    const { files, source } = await loadTramStreet();
    const { simfile } = parseSimfileSource(source, { files });
    const plan = buildViewerPlan(simfile, readSimfileStreetNames(source, { files }))!;
    assert.deepEqual(plan.streets!.map((street) => street.name), ["Tram Street", "Tram Street", "Oak Street", "Elm Street", "Market Walk"]);
    assert.deepEqual(plan.streets![2]!.points, [[30, 12], [30, 27], [30, 33], [30, 48]]);
    assert.equal(buildViewerPlan(simfile)!.streets, undefined);
  });

  it("lays out the street plan in metres with one band per undirected link", async () => {
    const { simfile } = await load();
    const plan = buildViewerPlan(simfile)!;
    assert.equal(plan.nodes.length, simfile.navigation!.nodes.length);
    // Nodes come in the map's lowered order (sorted by position), so look the oak corner up by position.
    assert.ok(plan.nodes.some(([x, z]) => x === 30 && z === 27));
    // One band per undirected link: one-way links count once, two-way pairs once.
    const undirected = new Set(simfile.navigation!.links.map(([a, b]) => (a < b ? a + ":" + b : b + ":" + a)));
    assert.equal(plan.links.length, undirected.size);
    assert.ok(plan.links.every((link) => link.width === 3));
    assert.deepEqual(plan.lines.map((line) => [line.id, line.mode, line.stops.map((stop) => stop.id)]), [
      ["line-1", "tram", ["west", "market-east", "east", "market-west"]],
    ]);
    assert.deepEqual(plan.bodies, [{ id: "tram-1", line: "line-1", size: [18, 2.4] }]);
    const oak = plan.places.find((place) => place.id === "oak")!;
    assert.deepEqual(oak, { at: [30, 12], id: "oak", kind: "room", label: "Oak Lane", room_id: "room:tram-street:oak" });
    assert.equal(plan.places.find((place) => place.id === "market")?.kind, "square");
  });

  it("follows every walker and body through the recorded ticks", async () => {
    const { simfile, trace } = await load();
    const samples = buildViewerPlanSamples(simfile, trace)!;
    assert.equal(samples.length, trace.samples.length);
    const first = samples[0]!;
    assert.deepEqual(first.walkers.map((walker) => walker.id), ["ana", "bo", "cy", "dee", "eli", "fox", "gus", "hal"]);
    assert.deepEqual(first.walkers.find((walker) => walker.id === "ana")?.at, [25, 12, 0]);
    assert.equal(first.bodies[0]?.id, "tram-1");
    for (const sample of samples) {
      for (const walker of sample.walkers) {
        assert.ok(walker.trail.length >= 2 && walker.trail.length <= 12);
        assert.deepEqual(walker.trail.at(-1), walker.at);
        if (walker.times) assert.equal(walker.times.length, walker.trail.length);
      }
    }
    const states = new Set(samples.flatMap((sample) => sample.walkers.map((walker) => walker.state)));
    assert.ok(states.has("walking") && states.has("home"));
  });

  it("thins long trails but keeps both ends", () => {
    const points = Array.from({ length: 49 }, (_, index) => index);
    const thinned = thinTrail(points, 5);
    assert.deepEqual(thinned, [0, 12, 24, 36, 48]);
    assert.deepEqual(thinTrail([1, 2], 5), [1, 2]);
  });

  it("has no plan without navigation", async () => {
    const { simfile } = await load();
    const flat = { ...simfile, navigation: undefined };
    assert.equal(buildViewerPlan(flat), undefined);
    assert.equal(buildViewerPlanSamples(flat, { ...(await load()).trace }), undefined);
  });
});
