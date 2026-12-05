import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { navigationWalkGraph, walkBetweenNodes, walkTicks } from "./derived-walk.js";
import { runSimfileTrace } from "./trace-run.js";

// door -> corner is 30 m and corner -> till 40 m: a 70 m walk from home to the shop.
const world = ({ places = "{ home: { at: door }, shop: { at: till } }", movement = "movement: { walk_speed: 1.5 }",
  extra = "", move = "{ action: move, agent: ana, to: shop }" } = {}) => `simfile_version: "0.1"
name: walking
clock: { seed: walk-seed, tick: 1s, sim_per_tick: 10s }
places: ${places}
presence: { ana: home, bo: home }
${movement}
map:
  points: { door: [0, 0], corner: [30, 0], till: [30, 40], gate: [60, 0] }
  ways: [door - corner - till, corner - gate]
${extra}
rules:
  go: { fire: once, when: { event: clock.sync }, do: [${move}] }
`;
const run = (source: string, ticks = 20) =>
  runSimfileTrace(parseSimfileSource(source).simfile, { runId: "walk", seed: "walk-seed", ticks });
const moves = (source: string) => run(source).events
  .filter((event) => event.kind === "presence.left" || event.kind === "presence.arrived")
  .map((event) => `${event.kind} ${event.actor} ${(event.payload as { tick: number }).tick}`);
const handWritten = world({ places: "{ home: {}, shop: {} }", movement: "",
  extra: "routes: { home-shop: { from: home, to: shop, travel_ticks: 5, walk: { from: door, to: till } } }" });

describe("derived walking", () => {
  it("derives the walk a hand-written route takes, and runs byte for byte like it", () => {
    const { simfile } = parseSimfileSource(handWritten);
    const derived = walkBetweenNodes(navigationWalkGraph(simfile.navigation!), 0, simfile.navigation!.nodes.findIndex(([x, , z]) => x === 30 && z === 40))!;
    assert.deepEqual(derived.via, (simfile.routes["home-shop"]!.walk as { via: unknown }).via);
    assert.equal(derived.length, 70);
    const [a, b] = [run(world()), run(handWritten)];
    assert.deepEqual(a.events.map(stableStringify), b.events.map(stableStringify));
    assert.deepEqual(a.samples.map(stableStringify), b.samples.map(stableStringify));
  });

  it("takes the walk's length over the walking speed, rounded up to whole ticks", () => {
    assert.equal(walkTicks(70, 1.5, 10), 5);
    assert.equal(walkTicks(60, 1.5, 10), 4);
    assert.equal(walkTicks(61, 1.5, 10), 5);
    assert.equal(walkTicks(1, 3, 10), 1);
    assert.deepEqual(moves(world()), ["presence.arrived ana 0", "presence.arrived bo 0", "presence.left ana 0", "presence.arrived ana 5"]);
  });

  it("uses an actor's own walking speed before the world's", () => {
    const source = world({ extra: "actors: { ana: { walk_speed: 0.5 } }" });
    assert.ok(moves(source).includes("presence.arrived ana 14"));
  });

  it("walks a party at its slowest member's pace", () => {
    const source = world({ extra: "actors: { bo: { walk_speed: 0.7 } }", move: "{ action: move, agent: ana, with: [bo], to: shop }" });
    assert.deepEqual(moves(source).slice(2), ["presence.left ana 0", "presence.left bo 0", "presence.arrived ana 10", "presence.arrived bo 10"]);
  });

  it("lets a declared route for the pair win over the derived walk", () => {
    const declared = world({ extra: "routes: { slow: { from: home, to: shop, travel_ticks: 9 } }" });
    assert.ok(moves(declared).includes("presence.arrived ana 9"));
    const named = world({ extra: "routes: { lane: { from: home, to: shop, travel_ticks: 7 } }", move: "{ action: move, agent: ana, route: lane, to: shop }" });
    assert.ok(moves(named).includes("presence.arrived ana 7"));
  });

  it("derives nothing without a walking speed, so a move with no route stays put as before", () => {
    const source = world({ movement: "" });
    assert.deepEqual(moves(source), ["presence.arrived ana 0", "presence.arrived bo 0"]);
    assert.deepEqual(parseSimfileSource(source).warnings, ['rule "go" action move has no route from home to shop']);
    assert.deepEqual(parseSimfileSource(world()).warnings, []);
  });

  it("refuses place points and walking speeds it cannot use", () => {
    assert.throws(() => parseSimfileSource(world({ movement: "movement: { walk_speed: 0.2 }" })), /walk_speed|>=0.3/u);
    assert.throws(() => parseSimfileSource(world({ movement: "movement: { walk_speed: 3.5 }" })), /walk_speed|<=3/u);
    assert.throws(() => parseSimfileSource(world({ places: "{ home: { at: dor }, shop: {} }" })), /unknown point dor/u);
    const flat = `simfile_version: "0.1"\nname: flat\nclock: { seed: s, tick: 1s }\n`;
    assert.throws(() => parseSimfileSource(`${flat}places: { home: { at: 0 } }\n`), /place home has a point but the world has no map or navigation/u);
    assert.throws(() => parseSimfileSource(`${flat}movement: { walk_speed: 1.2 }\n`), /walk_speed derives walks from a map or navigation/u);
  });
});

// Worlds written before derived walking, run with today's engine, against digests recorded
// from the engine before it existed. Declaring no walking speed must change nothing.
describe("worlds without derived walking", () => {
  const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const read = (file: string) => readFile(path.join(root, file), "utf8");
  const digest = (source: string, files?: Record<string, string>) => {
    const { simfile } = parseSimfileSource(source, { files });
    const trace = runSimfileTrace(simfile, { runId: "old", seed: simfile.clock.seed, ticks: 80 });
    const hash = createHash("sha256");
    for (const record of [...trace.events, ...trace.samples]) hash.update(stableStringify(record) + "\n");
    return hash.digest("hex");
  };

  it("run byte-identical to the engine before derived walking", async () => {
    assert.equal(digest(await read("fixtures/maps/tram-street-raw/Simfile")),
      "03554248881364539d0c6be3fae0657532c4c1e15647081911d3505b7ebedcf7");
    const town = { "./town.geojson": await read("examples/small-town/town.geojson") };
    assert.equal(digest(await read("fixtures/maps/small-town-routes/Simfile"), town),
      "843bd782ea4546e82ccaa38c53fcb9cc24754b4fe7f02e3133265d7fd120aa20");
  });
});
