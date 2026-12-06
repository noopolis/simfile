import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { stableStringify } from "../ledger/stable.js";
import { navigationWalkGraph, walkBetweenNodes, walkTicks } from "../runtime/derived-walk.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { lowerSimfileMap, mapPlaceUses, mapStreetNames } from "./map-lower.js";
import { loadTramStreet } from "./map.test-helper.js";
import type { Simfile } from "./model.js";
import { parseSimfileSource, readSimfileStreetNames } from "./parse.js";
import { actorWalkSpeed, standingNode } from "./walking.js";

// Golden equivalence for the short form. fixtures/maps/tram-street is written with a map file;
// fixtures/maps/tram-street-raw is the same world as it was written before, in the
// low-level form with hand-rounded keyframes.
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, file), "utf8");
const TICKS = 80;
const run = (simfile: Simfile) => runSimfileTrace(simfile, { runId: "tram-street", seed: "tram-street-1", ticks: TICKS });
const key = (at: readonly number[]) => `${at[0]},${at[1]},${at[2]}`;
const sameHeading = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-4;
const walks = (simfile: Simfile) => Object.entries(simfile.routes).flatMap(([id, route]) => {
  const ride = route.ride && !("blocked" in route.ride) ? route.ride : undefined;
  const walk = route.walk && !("blocked" in route.walk) ? route.walk : undefined;
  return [[`${id}/walk`, walk?.via], [`${id}/access`, ride?.access?.via], [`${id}/exit`, ride?.exit?.via]]
    .filter((entry): entry is [string, [number, number][]] => !!entry[1]);
});

// Foot trails, sub-tick motion and positions come from the courses; everything else must match.
const PHYSICAL = new Set(["at", "trail", "trailTimes", "progress", "motion"]);
const withoutPositions = (value: unknown): unknown => Array.isArray(value) ? value.map(withoutPositions)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([k]) => !PHYSICAL.has(k)).map(([k, v]) => [k, withoutPositions(v)]))
    : value;

describe("tram-street golden: short form against the raw form", async () => {
  const example = await loadTramStreet();
  const short = parseSimfileSource(example.source, { files: example.files }).simfile;
  const raw = parseSimfileSource(await read("fixtures/maps/tram-street-raw/Simfile")).simfile;
  const shortNav = short.navigation!, rawNav = raw.navigation!;
  const shortNode = new Map(shortNav.nodes.map((node, i) => [key(node), i]));
  const toShort = (node: number) => shortNode.get(key(rawNav.nodes[node]!))!;

  it("has every raw node at the same position", () => {
    for (const node of rawNav.nodes) assert.ok(shortNode.has(key(node)), `missing node at ${key(node)}`);
  });

  it("has the raw walking links, plus only the tram loop the raw world drew outside the network", () => {
    const rawLinks = new Set(rawNav.links.map(([from, to]) => `${toShort(from)}>${toShort(to)}`));
    const shortLinks = shortNav.links.map(([from, to]) => `${from}>${to}`);
    assert.deepEqual(shortLinks.filter((link) => rawLinks.has(link)).sort(), [...rawLinks].sort());
    const track = new Set(short.services!["line-1"]!.stops.flatMap((stop) =>
      stop.via!.slice(1).map(([, node], i) => `${stop.via![i]![1]}>${node}`)));
    assert.deepEqual(shortLinks.filter((link) => !rawLinks.has(link)).sort(), [...track].sort());
    assert.equal(track.size, 8);
  });

  it("starts everyone on the same spot", () => {
    assert.deepEqual(Object.fromEntries(Object.entries(rawNav.foot_starts!).map(([id, node]) => [id, toShort(node)])), shortNav.foot_starts);
  });

  // The raw world's walk-only routes are gone from the short form; its walkers walk derived ways.
  const rawWalkers = new Map(Object.values(raw.rules).flatMap((rule) => rule.do.flatMap((action) =>
    action.action === "move" && action.route && raw.routes[action.route]?.walk ? [[action.route, action.agent] as const] : [])));
  const derivedWalk = (id: string) => {
    const route = raw.routes[id]!, actor = rawWalkers.get(id)!;
    const leg = walkBetweenNodes(navigationWalkGraph(shortNav), standingNode(short, actor, route.from)!, standingNode(short, actor, route.to)!)!;
    return { via: leg.via, ticks: walkTicks(leg.length, actorWalkSpeed(short, actor)!, 6) };
  };

  it("walks the same points, with progress the raw world rounded to two decimals", () => {
    const shortWalks = new Map(walks(short));
    for (const [id, gates] of walks(raw)) {
      const derived = shortWalks.get(id) ?? derivedWalk(id.replace(/\/walk$/u, "")).via;
      assert.deepEqual(derived.map(([, node]) => node), gates.map(([, node]) => toShort(node)), id);
      gates.forEach(([progress], i) => assert.ok(Math.abs(progress - derived[i]![0]) <= 0.005, `${id} gate ${i}`));
    }
  });

  it("derives the tram course through the raw keyframes' positions and headings", () => {
    const rawStops = raw.services!["line-1"]!.stops, shortStops = short.services!["line-1"]!.stops;
    assert.deepEqual(shortStops.map((stop) => [stop.id, stop.dwell_ticks, stop.travel_ticks]),
      rawStops.map((stop) => [stop.id, stop.dwell_ticks, stop.travel_ticks]));
    rawStops.forEach((stop, i) => {
      const derived = shortStops[i]!.path;
      assert.deepEqual(derived.map(([, x, y, z]) => [x, y, z]), stop.path.map(([, x, y, z]) => [x, y, z]), stop.id);
      stop.path.forEach((row, k) => assert.ok(sameHeading(row[4], derived[k]![4]), `${stop.id} heading ${k}`));
    });
    const [rawAt, shortAt] = [raw.bodies!["tram-1"]!.at, short.bodies!["tram-1"]!.at];
    assert.deepEqual(shortAt.slice(0, 3), rawAt.slice(0, 3));
    assert.ok(sameHeading(rawAt[3], shortAt[3]));
  });

  it("derives every walk-only route it dropped, with the raw route's travel time", () => {
    assert.deepEqual([...rawWalkers.keys()].sort(), ["canal-market", "elm-market", "elm-works", "mill-market", "oak-market"]);
    for (const id of rawWalkers.keys()) {
      assert.equal(short.routes[id], undefined, id);
      assert.equal(derivedWalk(id).ticks, raw.routes[id]!.travel_ticks, id);
    }
  });

  it("runs every event and every tick the same, apart from positions along the courses", () => {
    // A move on a named route records the route; a derived walk has none to record.
    const unnamed = (value: unknown): unknown => Array.isArray(value) ? value.map(unnamed)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).filter(([k, v]) => !(k === "route" && rawWalkers.has(v as string))).map(([k, v]) => [k, unnamed(v)]))
        : value;
    const a = run(short), b = unnamed(run(raw)) as ReturnType<typeof run>;
    assert.equal(a.events.length, b.events.length);
    assert.deepEqual(a.events.map((event) => stableStringify(withoutPositions(event))),
      b.events.map((event) => stableStringify(withoutPositions(event))));
    assert.deepEqual(a.samples.map((sample) => stableStringify(withoutPositions(sample))),
      b.samples.map((sample) => stableStringify(withoutPositions(sample))));
    // Progress by distance moves the tram through its turn sooner than the raw 0.1 and 0.2 keyframes did.
    let worst = 0;
    a.samples.forEach((sample, i) => {
      const other = b.samples[i]!;
      for (const [mine, theirs] of [[sample.transit, other.transit], [sample.bodies, other.bodies]] as const)
        (mine ?? []).forEach((entry, j) => {
          const there = (theirs as typeof mine)?.[j]?.at, here = entry.at;
          if (here && there) worst = Math.max(worst, Math.sqrt((here[0] - there[0]) ** 2 + (here[2] - there[2]) ** 2));
        });
    });
    assert.ok(worst > 0 && worst < 4, `positions differ by ${worst} m`);
  });
});

describe("tram-street golden: lowering", async () => {
  const { files, source } = await loadTramStreet();
  const lowered = lowerSimfileMap(YAML.parse(source), files) as Record<string, unknown>;

  it("lowers to the recorded low-level form", async () => {
    const golden = JSON.parse(await read("fixtures/maps/tram-street.lowered.json")) as Record<string, unknown>;
    for (const section of ["places", "navigation", "services", "bodies", "routes"])
      assert.deepEqual(lowered[section], golden[section], section);
  });

  it("runs identically when its lowered form is written out by hand", () => {
    const fromShort = run(parseSimfileSource(source, { files }).simfile);
    const fromLowered = run(parseSimfileSource(JSON.stringify(lowered), { path: "Simfile.json" }).simfile);
    assert.deepEqual(fromLowered.events.map(stableStringify), fromShort.events.map(stableStringify));
    assert.deepEqual(fromLowered.samples.map(stableStringify), fromShort.samples.map(stableStringify));
  });
});

describe("street names", () => {
  it("reads the names an inline map gives its ways, as lines of [x, z], and nothing else", () => {
    const map = { points: { a: [0, 0], b: [10, 0], c: [10, 5, 2] }, ways: [{ chain: "a - b > c", name: "High Street" }, "a - c"] };
    assert.deepEqual(mapStreetNames({ map }), [{ name: "High Street", points: [[0, 0], [10, 0], [10, 5]] }]);
    assert.deepEqual(mapStreetNames({}), []);
  });

  it("finds no names in a Simfile that does not read", () => {
    assert.deepEqual(readSimfileStreetNames("map: ./missing.geojson"), []);
    assert.deepEqual(readSimfileStreetNames("map: [unclosed"), []);
  });
});

describe("map place uses", () => {
  it("reads a place's presentation use from its point and leaves unhinted places out", () => {
    const collection = JSON.stringify({ type: "FeatureCollection", features: [
      { type: "Feature", properties: { id: "oak-1", use: "home" }, geometry: { type: "Point", coordinates: [0, 0] } },
      { type: "Feature", properties: { id: "stall-1", use: "market" }, geometry: { type: "Point", coordinates: [10, 0] } },
      { type: "Feature", properties: { id: "cafe-1" }, geometry: { type: "Point", coordinates: [20, 0] } },
      { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[0, 0], [10, 0], [20, 0]] } },
    ] });
    const document = { map: "./town.geojson", places: { oak: {}, market: { at: "stall-1" }, cafe: {} } };
    assert.deepEqual(mapPlaceUses(document, { "./town.geojson": collection }), { market: "market", oak: "home" });
  });
});
