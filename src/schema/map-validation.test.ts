import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { collection, line, lineMap, mapWorld, point, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const ways = (list: string) => mapWorld(`map:
  points: { oak: [0, 0], market: [10, 0], works: [20, 0] }
  ways: ${list}`);
const walking = (via: string, extra = "") => mapWorld(lineMap, `routes:
  r: { from: home, to: shop, travel_ticks: 4${extra}, walk: { via: ${via} } }`);
const tram = (stops: string, points = "{ a: [0, 0], b: [10, 0], c: [10, 5], d: [0, 5] }", list = "[a > b > c > d > a]") =>
  mapWorld(`map:
  points: ${points}
  ways: ${list}`, `services:
  line:
    mode: tram
    stops:
${stops}`);

describe("map validation: the map itself", () => {
  it("names the way and the unknown point", () => {
    refusesWith(ways("[oak - market, market - mrket]"), ["map", "ways", 1], "unknown point mrket");
  });

  it("points into the chain of a way record", () => {
    refusesWith(ways("[{ chain: oak - mrket, lanes: 2 }]"), ["map", "ways", 0, "chain"], "unknown point mrket");
  });

  it("reports grammar errors at the way", () => {
    refusesWith(ways("[oak - market, oak market]"), ["map", "ways", 1], "expected - or > between oak and market");
  });

  it("refuses a way from a point to itself", () => {
    refusesWith(ways("[oak - oak]"), ["map", "ways", 0], "a way cannot join oak to itself");
  });

  it("refuses the same directed pair from two ways", () => {
    refusesWith(ways("[oak - market, oak > market]"), ["map", "ways", 1], "oak > market is already declared by map.ways.0");
  });

  it("refuses a chain that doubles back over its own pair, naming it once", () => {
    refusesWith(ways("[oak - market - oak]"), ["map", "ways", 0], "this way joins market > oak twice");
  });

  it("hints at spaces when a single name holds a dash", () => {
    refusesWith(ways("[oak-market]"), ["map", "ways", 0], "a way joins at least two points; \"oak-market\" is one name, so put spaces around -");
  });

  it("says what a way is when it is neither a chain nor a record with one", () => {
    refusesWith(ways("[{ name: Oak Walk }]"), ["map", "ways", 0], "a way record needs a chain, such as chain: oak - market");
    refusesWith(ways("[12]"), ["map", "ways", 0], "a way is a chain such as oak - market, or a record with a chain, not 12");
    refusesWith(ways("[[oak, market]]"), ["map", "ways", 0], "a way is a chain such as oak - market, or a record with a chain, not [\"oak\",\"market\"]");
    refusesWith(ways("\n    - oak - market: works"), ["map", "ways", 0],
      "YAML reads \"oak - market: works\" as a record because of the colon; a chain has no colon");
    refusesWith(ways("[{ chain: oak - market, lane: 2 }]"), ["map", "ways", 0], "Unrecognized key: \"lane\"");
  });

  it("accepts the two directions of a pair as two one-way ways", () => {
    assert.doesNotThrow(() => parseSimfileSource(ways("[oak > market, market > oak]")));
  });

  it("refuses two points at one position", () => {
    refusesWith(mapWorld(`map:
  points: { oak: [5, 2, 0], elm: [5, 2] }
  ways: [oak - elm]`), ["map", "points", "oak"], "points elm and oak share the position [5, 2]");
  });

  it("refuses a repeated inline point name while reading the YAML", () => {
    assert.throws(() => parseSimfileSource(mapWorld(`map:
  points: { oak: [0, 0], oak: [1, 0] }
  ways: [oak - oak]`)), /Map keys must be unique/u);
  });

  it("refuses a map with fewer than two points", () => {
    refusesWith(mapWorld(`map:
  points: { oak: [0, 0] }
  ways: [oak - oak]`), ["map", "points"], "a map needs at least two points");
  });

  it("refuses a point with the wrong number of coordinates", () => {
    assert.throws(() => parseSimfileSource(mapWorld(`map:
  points: { oak: [0], elm: [1, 2] }
  ways: [oak - elm]`)), (error: { issues: { path: unknown[] }[] }) => {
      assert.deepEqual(error.issues[0]!.path, ["map", "points", "oak"]);
      return true;
    });
  });

  it("refuses a map file reference outside the Simfile's folder or of another type", () => {
    const message = "a map file is a ./ path inside the Simfile's folder ending in .geojson or .json";
    for (const reference of ["../street.geojson", "street.geojson", "./maps/../street.geojson", "./street.txt", "/street.geojson"])
      refusesWith(mapWorld(`map: ${reference}`), ["map"], message);
  });

  it("is a file or an inline map, never both", () => {
    refusesWith(mapWorld(`map:
  file: ./street.geojson
  points: { oak: [0, 0], elm: [1, 0] }
  ways: [oak - elm]`), ["map"], "Unrecognized key: \"file\"");
  });

  it("refuses hand-written nodes or links beside a map", () => {
    const message = "a world with a map generates navigation.nodes and links; remove them";
    refusesWith(mapWorld(lineMap, "navigation: { nodes: [[0, 0, 0, 0], [1, 0, 0, 0]] }"), ["navigation", "nodes"], message);
    refusesWith(mapWorld(lineMap, "navigation: { links: [[0, 1]] }"), ["navigation", "links"], message);
  });

  it("asks for the map file text when it was not provided", () => {
    const message = "map file ./street.geojson was not provided; pass its text in files[\"./street.geojson\"]";
    refusesWith(mapWorld("map: ./street.geojson"), ["map"], message);
    // Only the caller's own keys count, never ones inherited through the object's prototype.
    const inherited = Object.create({ "./street.geojson": collection(point("a", [0, 0]), point("b", [5, 0]), line([[0, 0], [5, 0]])) });
    refusesWith(mapWorld("map: ./street.geojson"), ["map"], message, inherited);
  });
});

describe("map validation: references by name", () => {
  it("refuses a node number where a point name belongs", () => {
    refusesWith(mapWorld(lineMap, "navigation: { foot_spacing: 0.6, foot_starts: { ana: 2 } }"),
      ["navigation", "foot_starts", "ana"], "expected a point name, not 2");
  });

  it("refuses an unknown standing point", () => {
    refusesWith(mapWorld(lineMap, "navigation: { foot_spacing: 0.6, foot_starts: { ana: nope } }"),
      ["navigation", "foot_starts", "ana"], "unknown point nope");
  });

  it("refuses an unknown arrival point and clearance point", () => {
    refusesWith(mapWorld(lineMap, "navigation: { foot_spacing: 0.6, foot_places: { ana: { shop: nope } } }"),
      ["navigation", "foot_places", "ana", "shop"], "unknown point nope");
    refusesWith(mapWorld(lineMap, "navigation: { foot_spacing: 0.6, foot_clearance: { nope: 1 } }"),
      ["navigation", "foot_clearance", "nope"], "unknown point nope");
  });

  it("refuses an unknown walking point", () => {
    refusesWith(walking("[oak, mrket]"), ["routes", "r", "walk", "via", 1], "unknown point mrket");
  });

  it("refuses a progress marker in a map world", () => {
    refusesWith(walking("[[0, oak], [1, market]]"), ["routes", "r", "walk", "via", 0], "expected a point name, not [0,\"oak\"]");
  });

  it("refuses a walk between points no way joins", () => {
    refusesWith(walking("[oak, works]"), ["routes", "r", "walk", "via", 1], "no way leads from oak to works");
  });

  it("checks a two-way route in reverse, and a one-way route only forward", () => {
    refusesWith(walking("[market, works, depot]"), ["routes", "r", "walk", "via", 2], "no way leads from depot to works");
    assert.doesNotThrow(() => parseSimfileSource(walking("[market, works, depot]", ", direction: one_way")));
  });

  it("refuses an unknown body point", () => {
    refusesWith(mapWorld(lineMap, "bodies: { cart: { place: home, at: nope, size: [2, 1, 1] } }"),
      ["bodies", "cart", "at"], "unknown point nope");
  });

  it("refuses a via point that its authored path does not pass", () => {
    refusesWith(mapWorld(lineMap, `bodies: { cart: { place: home, at: oak, size: [2, 1, 1] } }
routes:
  r:
    from: home
    to: shop
    travel_ticks: 4
    direction: one_way
    clearance:
      ana: { body: cart, path: [[0, 0, 0, 0, 0], [1, 10, 0, 0, 0]], via: [oak, works] }`),
    ["routes", "r", "clearance", "ana", "via", 1], "point works is not on the path after progress 0");
  });
});

describe("map validation: service stops", () => {
  it("refuses a stop with both at and path", () => {
    refusesWith(tram(`      - { id: s1, at: a, path: [[0, 0, 0, 0, 0], [1, 10, 0, 0, 0]], dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: c, dwell_ticks: 1, travel_ticks: 2 }`), ["services", "line", "stops", 0], "a stop takes at or path, not both");
  });

  it("refuses a line that mixes at and path stops", () => {
    refusesWith(tram(`      - { id: s1, at: a, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, path: [[0, 10, 0, 5, 0], [1, 0, 0, 0, 0]], dwell_ticks: 1, travel_ticks: 2 }`),
    ["services", "line", "stops"], "every stop of a line takes at, or every stop takes path");
  });

  it("refuses a via beside at", () => {
    refusesWith(tram(`      - { id: s1, at: a, via: [a, b], dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: c, dwell_ticks: 1, travel_ticks: 2 }`), ["services", "line", "stops", 0, "via"], "a stop with at derives its via");
  });

  it("refuses two neighbouring stops at one point", () => {
    refusesWith(tram(`      - { id: s1, at: a, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: a, dwell_ticks: 1, travel_ticks: 2 }`), ["services", "line", "stops", 1, "at"], "stops s1 and s2 are both at a");
  });

  it("refuses a stop no way leads to", () => {
    refusesWith(tram(`      - { id: s1, at: a, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: c, dwell_ticks: 1, travel_ticks: 2 }`, undefined, "[a > b > c]"),
    ["services", "line", "stops", 0, "at"], "no way leads from c to a");
  });

  it("refuses an unheaded point two courses pass at an angle", () => {
    const stops = (a: string, b: string) => `      - { id: s1, at: ${a}, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: ${b}, dwell_ticks: 1, travel_ticks: 2 }`;
    refusesWith(mapWorld(`map:
  points: { a: [0, 0], b: [10, 0], c: [20, 0], d: [10, 10] }
  ways: [a > b > c > a, d > b > d]`, `services:
  east:
    mode: tram
    stops:
${stops("a", "c")}
  north:
    mode: tram
    stops:
${stops("b", "d")}`), ["map", "points", "b"], "point b is passed heading 0 and heading 90; give it a heading");
  });

  it("refuses a line that comes back to its first stop facing the other way", () => {
    refusesWith(tram(`      - { id: s1, at: p, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: r, dwell_ticks: 1, travel_ticks: 2 }`, "{ p: [0, 0], q: [100, 0], r: [110, 5], s: [110, -5] }",
    "[p - q, q > r > s > q]"), ["services", "line", "stops"],
    "line line comes back to p facing the other way, because its course turns back an odd number of times; "
      + "give it a loop to turn on or another turn back");
  });

  it("keeps an authored heading on a point a shuttle passes both ways", () => {
    const stops = `      - { id: s1, at: a, dwell_ticks: 1, travel_ticks: 2 }
      - { id: s2, at: c, dwell_ticks: 1, travel_ticks: 2 }`;
    const { simfile } = parseSimfileSource(tram(stops, "{ a: [0, 0], b: { at: [10, 0], heading: 30 }, c: [20, 0] }", "[a - b - c]"));
    assert.deepEqual(simfile.services!.line!.stops[0]!.path[1], [0.5, 10, 0, 0, 0.5235987756]);
  });
});
