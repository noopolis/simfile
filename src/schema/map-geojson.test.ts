import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MAP_FILE_MAX_CODE_UNITS } from "./map-model.js";
import { collection, line, mapWorld, point, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const REF = "./street.geojson";
const world = mapWorld(`map: ${REF}`);
const parseMap = (text: string) => parseSimfileSource(world, { files: { [REF]: text } }).simfile;
const refuses = (text: string, issuePath: (string | number)[], message: string) =>
  refusesWith(world, issuePath, message, { [REF]: text });

describe("GeoJSON map files", () => {
  it("lowers points named by id and the ways through them", () => {
    const simfile = parseMap(collection(point("oak", [0, 0]), point("market", [10, 5], { heading: 90 }), line([[0, 0], [10, 5]])));
    assert.deepEqual(simfile.navigation!.nodes, [[0, 0, 0, 0], [10, 0, 5, 1.5707963268]]);
    assert.deepEqual(simfile.navigation!.links, [[0, 1], [1, 0]]);
  });

  it("reads positions as [x, z, elevation], the same order as inline points", () => {
    const fromFile = parseMap(collection(point("low", [0, 0, 2]), point("high", [4, 3, 6]), line([[0, 0, 2], [4, 3, 6]])));
    assert.deepEqual(fromFile.navigation!.nodes, [[0, 2, 0, 0], [4, 6, 3, 0]]);
    const inline = parseSimfileSource(mapWorld(`map:
  points: { low: [0, 0, 2], high: [4, 3, 6] }
  ways: [low - high]`)).simfile;
    assert.deepEqual(inline.navigation, fromFile.navigation);
  });

  it("refuses an elevation property, since the third coordinate is the elevation", () => {
    refuses(collection(point("a", [0, 0], { elevation: 2 }), point("b", [5, 0]), line([[0, 0], [5, 0]])),
      ["map", "features", 0, "properties", "elevation"], "give a point's elevation as its third coordinate");
  });

  it("turns unmatched vertices into unnamed points that still join ways", () => {
    const simfile = parseMap(collection(point("a", [0, 0]), point("b", [20, 0]),
      line([[0, 0], [10, 0]]), line([[10, 0], [20, 0]], { oneway: true })));
    assert.equal(simfile.navigation!.nodes.length, 3);
    assert.deepEqual(simfile.navigation!.links, [[0, 1], [1, 0], [1, 2]]);
  });

  it("carries section, lanes and width, keeps a human name apart, and ignores other tags", () => {
    const simfile = parseMap(collection(point("a", [0, 0], { name: "Quay Steps" }), point("b", [5, 0]),
      line([[0, 0], [5, 0]], { name: "Main Street", section: "quay", lanes: 2, width: 3, highway: "footway", oneway: true })));
    assert.deepEqual(simfile.navigation!.links, [[0, 1, "quay", { lanes: 2, width: 3 }]]);
  });

  it("reads OpenStreetMap-style text tags", () => {
    const links = (tags: Record<string, unknown>) =>
      parseMap(collection(point("a", [0, 0]), point("b", [5, 0]), line([[0, 0], [5, 0]], tags))).navigation!.links;
    assert.deepEqual(links({ lanes: "2", width: "1.5", oneway: "yes" }), [[0, 1, { lanes: 2, width: 1.5 }]]);
    assert.deepEqual(links({ oneway: "no" }), [[0, 1], [1, 0]]);
    assert.deepEqual(links({ oneway: "-1" }), [[1, 0]]);
    assert.deepEqual(links({ oneway: "1" }), links({ oneway: true }));
  });

  it("refuses tags it cannot read, naming the tag", () => {
    const tagged = (tags: Record<string, unknown>) => collection(point("a", [0, 0]), point("b", [5, 0]), line([[0, 0], [5, 0]], tags));
    refuses(tagged({ lanes: "2;3" }), ["map", "features", 2, "properties", "lanes"], "lanes is a whole number of at least 1, not \"2;3\"");
    refuses(tagged({ lanes: 0 }), ["map", "features", 2, "properties", "lanes"], "lanes is a whole number of at least 1, not 0");
    refuses(tagged({ width: "wide" }), ["map", "features", 2, "properties", "width"], "width is a positive number of metres, not \"wide\"");
    refuses(tagged({ oneway: "reversible" }), ["map", "features", 2, "properties", "oneway"], "oneway is yes, no or -1, not \"reversible\"");
  });

  it("does not depend on feature order", () => {
    const features = [point("a", [0, 0]), line([[0, 0], [3, 4], [6, 0]]), point("c", [6, 0]), point("b", [3, 4])];
    assert.deepEqual(parseMap(collection(...features)).navigation, parseMap(collection(...features.reverse())).navigation);
  });

  it("reads a file that starts with a byte-order mark", () => {
    const text = collection(point("a", [0, 0]), point("b", [5, 0]), line([[0, 0], [5, 0]]));
    assert.deepEqual(parseMap(`﻿${text}`), parseMap(text));
  });

  it("refuses text that is not JSON", () => {
    refuses("{ not json", ["map"], "map file ./street.geojson is not valid JSON");
  });

  it("refuses a key repeated within one object", () => {
    refuses(`{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"id":"a"},"geometry":{"type":"Point","coordinates":[0,0]}},
      {"type":"Feature","properties":{"lanes":1,"lanes":2},"geometry":{"type":"LineString","coordinates":[[0,0],[5,0]]}}]}`,
    ["map", "features", 1, "properties"], "key lanes appears twice");
  });

  it("refuses JSON that is not a FeatureCollection", () => {
    refuses(JSON.stringify({ type: "Feature" }), ["map"], "map file ./street.geojson is not a GeoJSON FeatureCollection");
  });

  it("refuses a file with no ways at the map, not at the generated network", () => {
    const message = "map file ./street.geojson has no LineString features; a map needs at least one way";
    refuses(collection(), ["map"], message);
    refuses(collection(point("a", [0, 0]), point("b", [5, 0])), ["map"], message);
  });

  it("refuses longitude and latitude, and a named coordinate system", () => {
    refuses(collection(point("a", [13.4049, 52.52]), line([[13.4049, 52.52], [13.4051, 52.5203]])), ["map"],
      "map file ./street.geojson looks like longitude and latitude; a map file is in local metres");
    refuses(JSON.stringify({ type: "FeatureCollection", crs: { type: "name", properties: { name: "EPSG:4326" } }, features: [] }),
      ["map", "crs"], "map file ./street.geojson names a coordinate system; a map file is in local metres and names none");
  });

  it("refuses other geometry types", () => {
    refuses(collection(point("a", [0, 0]), { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [] } }),
      ["map", "features", 1], "a map holds Point and LineString features, not Polygon");
  });

  it("refuses a Point without an id, even with a human name", () => {
    refuses(collection(point(undefined, [0, 0], { name: "Main Square" }), point("b", [1, 0])), ["map", "features", 0],
      "a Point feature needs an id property");
  });

  it("refuses a point id that is not an identifier", () => {
    refuses(collection(point("Main Square", [0, 0])), ["map", "features", 0, "properties", "id"],
      "expected lowercase identifier with letters, numbers, dashes, or underscores");
  });

  it("refuses a point declared twice", () => {
    refuses(collection(point("a", [0, 0]), point("b", [1, 0]), point("a", [2, 0])), ["map", "features", 2],
      "point a is declared twice, by features.0 and features.2");
  });

  it("refuses bad coordinates with their paths", () => {
    refuses(collection(line([[0, 0]])), ["map", "features", 0, "geometry", "coordinates"], "Too small: expected array to have >=2 items");
  });

  it("refuses two named points at one position", () => {
    refuses(collection(point("a", [0, 0]), point("b", [0, 0]), line([[0, 0], [1, 0]])), ["map", "features", 1],
      "points a and b share the position [0, 0]");
  });

  it("refuses a way that stays on one vertex", () => {
    refuses(collection(point("a", [0, 0]), line([[0, 0], [0, 0]])), ["map", "features", 1], "a way cannot join a to itself");
  });

  it("refuses a map file over its own limit, which the Simfile cap does not include", () => {
    refuses(" ".repeat(MAP_FILE_MAX_CODE_UNITS + 1), ["map"], `map file ./street.geojson exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`);
  });
});
