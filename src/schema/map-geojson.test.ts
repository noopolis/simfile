import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { readSimfileFiles } from "./map-file.js";
import { MAP_FILE_MAX_CODE_UNITS } from "./map-model.js";
import { mapWorld, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const REF = "./street.geojson";
const world = mapWorld(`map: ${REF}`);
const point = (name: string | undefined, coordinates: number[], extra: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties: { ...(name && { name }), ...extra }, geometry: { type: "Point", coordinates } });
const line = (coordinates: number[][], properties: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
const collection = (...features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });
const parseMap = (text: string) => parseSimfileSource(world, { files: { [REF]: text } }).simfile;
const refuses = (text: string, issuePath: (string | number)[], message: string) =>
  refusesWith(world, issuePath, message, { [REF]: text });

describe("GeoJSON map files", () => {
  it("lowers named points and the ways through them", () => {
    const simfile = parseMap(collection(point("oak", [0, 0]), point("market", [10, 5], { heading: 90 }), line([[0, 0], [10, 5]])));
    assert.deepEqual(simfile.navigation!.nodes, [[0, 0, 0, 0], [10, 0, 5, 1.5707963268]]);
    assert.deepEqual(simfile.navigation!.links, [[0, 1], [1, 0]]);
  });

  it("reads the third coordinate and the elevation property as y", () => {
    const simfile = parseMap(collection(point("low", [0, 0, 2]), point("high", [4, 0], { elevation: 6 }), line([[0, 0, 2], [4, 0, 6]])));
    assert.deepEqual(simfile.navigation!.nodes.map((node) => node[1]), [2, 6]);
    assert.deepEqual(simfile.navigation!.links, [[0, 1], [1, 0]]);
  });

  it("turns unmatched vertices into unnamed points that still join ways", () => {
    const simfile = parseMap(collection(point("a", [0, 0]), point("b", [20, 0]),
      line([[0, 0], [10, 0]]), line([[10, 0], [20, 0]], { oneway: true })));
    assert.equal(simfile.navigation!.nodes.length, 3);
    assert.deepEqual(simfile.navigation!.links, [[0, 1], [1, 0], [1, 2]]);
  });

  it("carries name, section, lanes and width and ignores foreign properties", () => {
    const simfile = parseMap(collection(point("a", [0, 0]), point("b", [5, 0]),
      line([[0, 0], [5, 0]], { name: "quay", lanes: 2, width: 3, highway: "footway", oneway: true })));
    assert.deepEqual(simfile.navigation!.links, [[0, 1, "quay", { lanes: 2, width: 3 }]]);
  });

  it("does not depend on feature order", () => {
    const features = [point("a", [0, 0]), line([[0, 0], [3, 4], [6, 0]]), point("c", [6, 0]), point("b", [3, 4])];
    assert.deepEqual(parseMap(collection(...features)).navigation, parseMap(collection(...features.reverse())).navigation);
  });

  it("refuses text that is not JSON", () => {
    refuses("{ not json", ["map"], "map file ./street.geojson is not valid JSON");
  });

  it("refuses JSON that is not a FeatureCollection", () => {
    refuses(JSON.stringify({ type: "Feature" }), ["map"], "map file ./street.geojson is not a GeoJSON FeatureCollection");
  });

  it("refuses other geometry types", () => {
    refuses(collection(point("a", [0, 0]), { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [] } }),
      ["map", "features", 1], "a map holds Point and LineString features, not Polygon");
  });

  it("refuses an unnamed Point", () => {
    refuses(collection(point(undefined, [0, 0]), point("b", [1, 0])), ["map", "features", 0], "a Point feature needs a name property");
  });

  it("refuses a point name that is not an identifier", () => {
    refuses(collection(point("Main Square", [0, 0])), ["map", "features", 0, "properties", "name"],
      "expected lowercase identifier with letters, numbers, dashes, or underscores");
  });

  it("refuses a point declared twice", () => {
    refuses(collection(point("a", [0, 0]), point("b", [1, 0]), point("a", [2, 0])), ["map", "features", 2],
      "point a is declared twice, by features.0 and features.2");
  });

  it("refuses two elevations that disagree", () => {
    refuses(collection(point("a", [0, 0, 1], { elevation: 2 })), ["map", "features", 0], "point a gives two elevations, 1 and 2");
  });

  it("refuses bad coordinates and bad way properties with their paths", () => {
    refuses(collection(line([[0, 0]])), ["map", "features", 0, "geometry", "coordinates"], "Too small: expected array to have >=2 items");
    refuses(collection(line([[0, 0], [1, 0]], { lanes: 0 })), ["map", "features", 0, "properties", "lanes"],
      "Too small: expected number to be >=1");
  });

  it("refuses two named points at one position", () => {
    refuses(collection(point("a", [0, 0]), point("b", [0, 0]), line([[0, 0], [1, 0]])), ["map", "features", 1],
      "points a and b share the position [0, 0, 0]");
  });

  it("refuses a way that stays on one vertex", () => {
    refuses(collection(point("a", [0, 0]), line([[0, 0], [0, 0]])), ["map", "features", 1], "a way cannot join a to itself");
  });

  it("refuses a map file over its own limit, which the Simfile cap does not include", () => {
    refuses(" ".repeat(MAP_FILE_MAX_CODE_UNITS + 1), ["map"], `map file ./street.geojson exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`);
  });
});

describe("reading map files beside a Simfile", () => {
  it("reads the referenced file relative to the Simfile's folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-map-"));
    try {
      const text = collection(point("a", [0, 0]), point("b", [1, 0]), line([[0, 0], [1, 0]]));
      await writeFile(path.join(dir, "street.geojson"), text);
      assert.deepEqual(await readSimfileFiles(path.join(dir, "Simfile"), world), { [REF]: text });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports a missing map file", async () => {
    await assert.rejects(readSimfileFiles("/nowhere/Simfile", world), (error: { issues: { path: unknown[]; message: string }[] }) => {
      assert.deepEqual(error.issues[0], { code: "custom", path: ["map"], message: "cannot read map file ./street.geojson" });
      return true;
    });
  });

  it("reads nothing for an inline map, no map, or a malformed Simfile", async () => {
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", mapWorld("map: { points: {}, ways: [] }")), {});
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", mapWorld("")), {});
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", "map: [unclosed"), {});
  });
});
