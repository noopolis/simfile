import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { MAP_REFERENCE as REF, sidecarSource } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, file), "utf8");

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const shuffle = <T>(items: readonly T[], next: () => number): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};
const lowered = (source: string, files?: Record<string, string>) => stableStringify(parseSimfileSource(source, { files }).simfile);

describe("maps lower the same whatever the source order", async () => {
  const inline = await read("examples/tram-street/Simfile");
  const geojson = await read("fixtures/maps/tram-street.geojson");
  const expected = lowered(inline);

  it("shuffles inline points and ways, and turns two-way chains around, over 32 seeds", () => {
    const document = YAML.parse(inline) as { map: { points: Record<string, number[]>; ways: string[] } };
    for (let seed = 1; seed <= 32; seed++) {
      const next = random(seed);
      const points = Object.fromEntries(shuffle(Object.entries(document.map.points), next));
      const ways = shuffle(document.map.ways, next)
        .map((chain) => !chain.includes(">") && next() < 0.5 ? chain.split(" - ").reverse().join(" - ") : chain);
      const shuffled = YAML.stringify({ ...document, map: { points, ways } });
      assert.equal(lowered(shuffled), expected, `seed ${seed}`);
    }
  });

  it("shuffles map file features and turns two-way lines around, over 32 seeds", () => {
    const collection = JSON.parse(geojson) as { features: { properties: { oneway?: boolean }; geometry: { type: string; coordinates: unknown[] } }[] };
    const source = sidecarSource(inline);
    for (let seed = 1; seed <= 32; seed++) {
      const next = random(seed);
      const features = shuffle(collection.features, next).map((feature) =>
        feature.geometry.type === "LineString" && !feature.properties.oneway && next() < 0.5
          ? { ...feature, geometry: { ...feature.geometry, coordinates: [...feature.geometry.coordinates].reverse() } }
          : feature);
      assert.equal(lowered(source, { [REF]: JSON.stringify({ ...collection, features }) }), expected, `seed ${seed}`);
    }
  });
});

describe("the same world as an inline map and as a map file", async () => {
  const inline = await read("examples/tram-street/Simfile");
  const files = { [REF]: await read("fixtures/maps/tram-street.geojson") };

  it("swaps the inline map for the reference and nothing else", () => {
    const source = sidecarSource(inline);
    assert.match(source, /^map: \.\/street\.geojson$/mu);
    assert.equal(YAML.parse(source).navigation.foot_spacing, 0.65);
    assert.ok(source.length < inline.length - 1000);
  });

  it("lowers to the same Simfile and runs the same events and samples", () => {
    const fromInline = parseSimfileSource(inline).simfile;
    const fromFile = parseSimfileSource(sidecarSource(inline), { files }).simfile;
    assert.equal(stableStringify(fromFile), stableStringify(fromInline));
    const options = { runId: "tram-street", seed: "tram-street-1", ticks: 80 };
    const a = runSimfileTrace(fromInline, options), b = runSimfileTrace(fromFile, options);
    assert.deepEqual(b.events.map(stableStringify), a.events.map(stableStringify));
    assert.deepEqual(b.samples.map(stableStringify), a.samples.map(stableStringify));
  });
});
