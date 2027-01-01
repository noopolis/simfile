import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { routePlannerWorld } from "../browser/cohortBenchmark.js";
import { stableStringify } from "../ledger/stable.js";
import { distance } from "../schema/map-graph.js";
import { shortestWay } from "../schema/map-shortest.js";
import { parseSimfileSource } from "../schema/parse.js";
import { buildModeAdjacency, computeWalkLengths, PlannerGraphCache } from "./planner-graph.js";
import { earliestArrival, earliestArrivalGraph, followWays, latestDepartureBy, latestDepartureByGraph, TRANSFER_TICKS, type PlannerWay } from "./planner-search.js";
import { Timetable } from "./planner-timetable.js";
import { RoutePlanner } from "./route-planner.js";
import { runSimfileTrace } from "./trace-run.js";
import type { RuntimeTraceEvent } from "./types.js";

const ledgerHash = (events: readonly RuntimeTraceEvent[]): string =>
  createHash("sha256").update(`${events.map(stableStringify).join("\n")}\n`).digest("hex");

/** Reference brute-force linear-scan search matching the pre-optimization algorithm for differential tests. */
const bruteForceSearch = (ways: readonly PlannerWay[], from: string, to: string, time: number,
  later: boolean, timetable: Timetable) => {
  if (from === to) return undefined;
  const start = later ? to : from, target = later ? from : to;
  type Label = { time: number; ways: PlannerWay[] };
  const better = (a: Label, b: Label | undefined): boolean => {
    if (!b) return true;
    if (a.time !== b.time) return later ? a.time > b.time : a.time < b.time;
    if (a.ways.length !== b.ways.length) return a.ways.length < b.ways.length;
    const key = (list: PlannerWay[]) => list.map((w) => `${w.from}>${w.to}>${w.way}`).join("|");
    return key(a.ways) < key(b.ways);
  };
  const step = (way: PlannerWay, at: number): number | undefined => {
    if (!way.ride) return later ? at - way.ticks : at + way.ticks;
    if (later) {
      const ride = timetable.last(way.ride.line, way.ride.board, way.ride.alight, at - way.ride.exit);
      return ride && ride.at + ride.dwell - way.ride.access;
    }
    const ride = timetable.next(way.ride.line, way.ride.board, way.ride.alight, at + way.ride.access);
    return ride && ride.arrive + way.ride.exit;
  };
  const labels = new Map<string, Label>([[start, { time, ways: [] }]]);
  const settled = new Set<string>();
  for (;;) {
    let place: string | undefined;
    for (const [id, label] of labels)
      if (!settled.has(id) && (place === undefined || better(label, labels.get(place)))) place = id;
    if (place === undefined) break;
    settled.add(place);
    const label = labels.get(place)!;
    for (const way of ways) {
      const near = later ? way.to : way.from, far = later ? way.from : way.to;
      if (near !== place || settled.has(far)) continue;
      const at = place === start ? label.time : later ? label.time - TRANSFER_TICKS : label.time + TRANSFER_TICKS;
      const next = step(way, at);
      if (next === undefined) continue;
      const candidate = { time: next, ways: later ? [way, ...label.ways] : [...label.ways, way] };
      if (better(candidate, labels.get(far))) labels.set(far, candidate);
    }
  }
  const found = labels.get(target);
  return found && followWays(found.ways, later ? found.time : time, timetable);
};

// Golden canonical ledger SHA-256 digests recorded on baseline main (896b5b1) before planner optimization.
const BASELINE_DIGESTS = {
  closuresAndDelays: "1449964d78fd4ac8a79f4982cd59987b99544e89f7fdf21583578214791a37a9",
  capacityOneDelays: "774cbecf6ed89cd1d89fb85ac05352c07b27871a307bdd518ad479258dbf8a5a",
  closuresDelaysNoisy: "6ebd5ee223f146f578eac94f7c0795eca0cc9fd590cddf6bb3a80ad994e94315"
} as const;

describe("route planner ledger equivalence with closures and delays", () => {
  it("produces byte-identical ledgers to pre-optimization baseline across closures, capacity delays and planner noise", () => {
    const cases = [
      { label: "closures and capacity-2 delays", runId: "eq-check", opts: { closures: true, replan: true, capacity: 2, refresh: "30m" }, expected: BASELINE_DIGESTS.closuresAndDelays },
      { label: "closures and capacity-1 delays", runId: "eq-cap1", opts: { closures: true, replan: true, capacity: 1, refresh: "30m" }, expected: BASELINE_DIGESTS.capacityOneDelays },
      { label: "closures, delays and planner error noise", runId: "eq-check", opts: { closures: true, replan: true, capacity: 2, refresh: "30m", error: "2m" }, expected: BASELINE_DIGESTS.closuresDelaysNoisy }
    ] as const;
    for (const entry of cases) {
      const { simfile } = parseSimfileSource(routePlannerWorld(60, entry.opts));
      const trace = runSimfileTrace(simfile, { runId: entry.runId, seed: simfile.clock.seed, ticks: 1440 });
      assert.equal(ledgerHash(trace.events), entry.expected, entry.label);
      assert.ok(trace.events.some((event) => event.kind === "navigation.closed"), `${entry.label}: closures ran`);
      assert.ok(trace.events.some((event) => event.kind === "service.boarded"), `${entry.label}: transit legs ran`);
      assert.ok(trace.events.some((event) => event.kind === "instrument.answered"), `${entry.label}: planner lookups recorded`);
    }
  });

  it("matches waking every cohort member on every tick (differential wake-skipping proof)", () => {
    for (const opts of [
      { closures: true, replan: true, capacity: 1, refresh: "30m" },
      { closures: true, replan: true, capacity: 2, refresh: "30m", error: "2m" }
    ]) {
      const { simfile } = parseSimfileSource(routePlannerWorld(30, opts));
      const normal = runSimfileTrace(simfile, { runId: "diff-wake", seed: simfile.clock.seed, ticks: 1440 });
      const everyTick = runSimfileTrace(simfile, { runId: "diff-wake", seed: simfile.clock.seed, ticks: 1440, diagnostics: { wakeEveryMember: true } });
      assert.deepEqual(normal.events.map(stableStringify), everyTick.events.map(stableStringify));
    }
  });
});

describe("indexed planner graph and search equivalence", () => {
  it("matches pairwise shortestWay distances bit-for-bit open and under closures", () => {
    const { simfile } = parseSimfileSource(routePlannerWorld(4));
    const positions = simfile.navigation!.nodes.map(([x, y, z]) => [x, y, z] as const);
    const places = Object.keys(simfile.places).sort();
    const spots = new Map(places.map((place) => [place, simfile.places[place]!.at!]));
    for (const closed of [[], ["bridge", "canal"]]) {
      const closedSet = new Set(closed);
      const outgoingMap = positions.map(() => new Map<number, number>());
      for (const [from, to, third] of simfile.navigation!.links) {
        if (typeof third === "string" && closedSet.has(third)) continue;
        outgoingMap[from]!.set(to, distance(positions[from]!, positions[to]!));
      }
      const walkGraph = { positions, outgoing: outgoingMap };
      const adj = outgoingMap.map((edges) => [...edges.entries()]);
      const lengths = computeWalkLengths(positions.length, adj, places, spots);
      assert.equal(lengths.hasSharedSpots, false);
      for (let i = 0; i < places.length; i += 1) {
        for (let j = 0; j < places.length; j += 1) {
          const got = lengths.dist[i * places.length + j]!;
          if (i === j) {
            assert.equal(got, -1);
            continue;
          }
          const way = shortestWay(walkGraph, spots.get(places[i]!)!, spots.get(places[j]!)!);
          const expected = way ? way.slice(1).reduce((sum, node, idx) => sum + distance(positions[way[idx]!]!, positions[node]!), 0) : -1;
          assert.equal(got, expected, `distance ${places[i]} -> ${places[j]} under closed=[${closed.join(",")}]`);
        }
      }
    }
  });

  it("matches brute-force search on equal-time tie-breaks and shared standing spots", () => {
    const places = ["a", "b", "c", "d"];
    const placeIndex = new Map(places.map((p, i) => [p, i]));
    const timetable = new Timetable({}, {}, 60);
    // Equal-time paths: a->b->d (4+1+4=9) vs a->c->d (4+1+4=9), plus competing way ids z-way vs m-way.
    const ways: PlannerWay[] = [
      { from: "a", to: "b", way: "z-way", mode: "bus", ticks: 4 },
      { from: "a", to: "b", way: "m-way", mode: "bus", ticks: 4 },
      { from: "b", to: "d", way: "r2", mode: "bus", ticks: 4 },
      { from: "a", to: "c", way: "r1", mode: "bus", ticks: 4 },
      { from: "c", to: "d", way: "r3", mode: "bus", ticks: 4 }
    ];
    const graph = { places, placeIndex, adj: buildModeAdjacency(ways, placeIndex, undefined), secondsPerTick: 60 };
    assert.deepEqual(earliestArrivalGraph(graph, "a", "d", 10, timetable), bruteForceSearch(ways, "a", "d", 10, false, timetable));
    assert.deepEqual(latestDepartureByGraph(graph, "a", "d", 50, timetable), bruteForceSearch(ways, "a", "d", 50, true, timetable));
    assert.deepEqual(earliestArrival(ways, "a", "d", 10, timetable), bruteForceSearch(ways, "a", "d", 10, false, timetable));
    assert.deepEqual(latestDepartureBy(ways, "a", "d", 50, timetable), bruteForceSearch(ways, "a", "d", 50, true, timetable));

    // Shared standing spots: a and b share node 0, c is at node 1 (distance 120m).
    // No direct walk exists between a and b, so the walk a -> c -> b must still be found.
    const sharedSpots = new Map([["a", 0], ["b", 0], ["c", 1]]);
    const sharedPlaces = ["a", "b", "c"];
    const sharedIndex = new Map(sharedPlaces.map((p, i) => [p, i]));
    const walks = computeWalkLengths(2, [[[1, 120]], [[0, 120]]], sharedPlaces, sharedSpots);
    assert.equal(walks.hasSharedSpots, true);
    const walkWays: PlannerWay[] = [
      { from: "a", to: "c", way: "walk", mode: "walk", ticks: 2 },
      { from: "c", to: "a", way: "walk", mode: "walk", ticks: 2 },
      { from: "b", to: "c", way: "walk", mode: "walk", ticks: 2 },
      { from: "c", to: "b", way: "walk", mode: "walk", ticks: 2 }
    ];
    const sharedGraph = { places: sharedPlaces, placeIndex: sharedIndex, adj: buildModeAdjacency([], sharedIndex, "walk"), walks, speed: 1, secondsPerTick: 60 };
    assert.deepEqual(earliestArrivalGraph(sharedGraph, "a", "b", 10, timetable), bruteForceSearch(walkWays, "a", "b", 10, false, timetable));
    assert.deepEqual(latestDepartureByGraph(sharedGraph, "a", "b", 50, timetable), bruteForceSearch(walkWays, "a", "b", 50, true, timetable));
  });

  it("reuses one speed-independent graph across 500 continuous walk speeds without cache thrashing", () => {
    const { simfile } = parseSimfileSource(routePlannerWorld(4));
    const cache = new PlannerGraphCache(simfile, 60);
    const spots = new Map(cache.places.map((place) => [place, simfile.places[place]!.at!]));
    const first = cache.searchGraph("", [], "commuters.0", "tram", "", spots, 1.0);
    for (let i = 1; i <= 500; i += 1) {
      const speed = 0.8 + (i / 500) * 1.2;
      const next = cache.searchGraph("", [], `commuters.${i}`, "tram", "", spots, speed);
      assert.equal(next.adj, first.adj, "declared mode adjacency is reused across speeds");
      assert.equal(next.walks, first.walks, "walk-length matrix is reused across speeds");
    }
    // Verify RoutePlanner scales answers accurately for distinct continuous speeds.
    const speeds = new Map([["slow", 0.8], ["fast", 2.0]]);
    const planner = new RoutePlanner("planner", simfile.instruments!.planner!, simfile, 60, "seed", (actor) => speeds.get(actor));
    planner.publish(planner.observe(0, new Set())!, "simfile:test:1");
    const slow = planner.ask("slow", "home-0", 0, { to: "work-19", mode: "walk" })!.lookup!.answer;
    const fast = planner.ask("fast", "home-0", 0, { to: "work-19", mode: "walk" })!.lookup!.answer;
    assert.ok(slow.duration > fast.duration * 2, `slow ${slow.duration}s should take more than 2x fast ${fast.duration}s`);
  });
});

it("repeated searches preserve shared entrances, timed shortcuts and ties in both directions", () => {
  const places = ["a", "b", "b-1", "c", "d"];
  const placeIndex = new Map(places.map((p, i) => [p, i]));
  const timetable = new Timetable({}, {}, 1);
  const routes = [{ from: "c", to: "d", way: "bus", mode: "bus", ticks: 2 }];
  const walks = {
    hasSharedSpots: true, placeCount: 5,
    dist: Float64Array.from([-1, 2, 2, -1, 30, 2, -1, 1, 2, 15, 2, 1, -1, 2, 15, -1, 2, 2, -1, 20, 1, 2, 3, 1, -1]),
  };
  const graph = { places, placeIndex, adj: buildModeAdjacency(routes, placeIndex, undefined), walks, speed: 1, secondsPerTick: 1 };
  const ways = [...routes];
  walks.dist.forEach((ticks, i) => {
    if (ticks > 0) ways.push({ from: places[Math.floor(i / 5)]!, to: places[i % 5]!, way: "walk", mode: "walk", ticks });
  });
  for (let i = 0; i < places.length; i++) earliestArrivalGraph(graph, "a", "d", 0, timetable);
  for (const from of places) for (const to of places) {
    assert.deepEqual(earliestArrivalGraph(graph, from, to, 0, timetable), bruteForceSearch(ways, from, to, 0, false, timetable));
    assert.deepEqual(latestDepartureByGraph(graph, from, to, 50, timetable), bruteForceSearch(ways, from, to, 50, true, timetable));
  }
});
