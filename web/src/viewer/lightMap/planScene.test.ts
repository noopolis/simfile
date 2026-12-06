import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { boxCorners, framePoint, pointInPolygon, projectOnTrack, sectionHeading, trackPath } from "../../../../src/plan-map/index.js";
import { runSimfileTrace } from "../../../../src/runtime/trace-run.js";
import { buildViewerTrace } from "../../../../src/runtime/viewer-trace.js";
import { parseSimfileSource, readSimfilePlaceUses, readSimfileStreetNames } from "../../../../src/schema/parse.js";
import type { ViewerPlan, ViewerSpatialSample } from "../types.js";
import type { LightWorldInput } from "./lightScene.js";
import { buildPlanStaticScene, placePlanFrame } from "./planScene.js";

// The console's city plan for the example town, placed at fractional ticks the way playback does.
const root = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [source, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };
const { simfile } = parseSimfileSource(source, { files });
const viewer = buildViewerTrace(simfile, runSimfileTrace(simfile, { runId: "town", seed: "small-town-1", ticks: 40 }), [], [],
  readSimfileStreetNames(source, { files }), readSimfilePlaceUses(source, { files }));
const plan = viewer.plan as ViewerPlan;
const input: LightWorldInput = {
  nodes: [], plan, presenceByAgent: {}, roomPaths: [], roomScale: 1, rooms: [],
  spatialSamples: viewer.spatial_samples as unknown as ViewerSpatialSample[], tickDurationMs: 1000,
};
const scene = buildPlanStaticScene(plan);
const toPlan = (p: readonly [number, number]): [number, number] => [p[0], -p[1]];

describe("the console's city plan", () => {
  it("draws every tram as sections on the ring that turn smoothly from frame to frame", () => {
    const track = trackPath(plan.lines[0]!.track);
    const last = new Map<string, number[]>();
    let worst = 0;
    for (let tick = 0; tick <= 39; tick += 1 / 30) {
      for (const body of placePlanFrame(input, scene, tick).bodies) {
        assert.ok(body.sections && body.sections.length === 3, `${body.id} is drawn articulated`);
        for (const section of body.sections) {
          for (const end of [section.rear, section.front]) assert.ok(projectOnTrack(track, toPlan(end)).distance < 1e-6);
        }
        const headings = body.sections.map((section) => sectionHeading({ front: toPlan(section.front), rear: toPlan(section.rear) }));
        const before = last.get(body.id);
        if (before) headings.forEach((h, i) => { worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(h - before[i]!), Math.cos(h - before[i]!)))); });
        last.set(body.id, headings);
      }
    }
    assert.ok(worst < 0.1, `sections turn at most ${worst} rad between frames`);
  });

  it("stands the residents at home in their living rooms", () => {
    const frame = placePlanFrame(input, scene, 0);
    const oak = scene.plan.layout.places.find((place) => place.label === "Oak Row")!;
    const living = oak.plan.rooms.find((room) => room.id === "living")!.rect;
    const corners = ([[living.x0, living.y0], [living.x1, living.y0], [living.x1, living.y1], [living.x0, living.y1]] as const)
      .map((corner) => framePoint(oak.frame, corner));
    const home = frame.actors.filter((actor) => actor.placeId === oak.id);
    assert.deepEqual(home.map((actor) => actor.id).sort(), ["ana", "dee"]);
    for (const actor of home) {
      assert.ok(pointInPolygon(toPlan([actor.x, actor.y]), corners), `${actor.id} stands in the living room`);
      assert.ok(pointInPolygon(toPlan([actor.x, actor.y]), boxCorners(oak.box)));
    }
  });
});
