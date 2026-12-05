import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../ledger/stable.js";
import { projectOnTrack, sectionHeading, trackPath, vehicleSections, type Point } from "../plan-map/index.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { buildViewerPlan, buildViewerPlanSamples } from "../runtime/viewer-plan.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// The pure-YAML example the website runs live in the page, its map handed over as text.
// It must stay browser-safe and keep its story: walkers walk, riders board and alight
// a tram on the ring, the trams never turn back, and everyone who sets out arrives.
const TICKS = 80;
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [source, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };

const stepAll = (seed?: string) => {
  const world = createBrowserWorld(source, { runId: "small-town", ticks: TICKS, seed, files });
  const events: RuntimeTraceEvent[] = [];
  const samples: ReturnType<typeof world.step>["sample"][] = [];
  while (!world.done) {
    const step = world.step();
    events.push(...step.events);
    samples.push(step.sample);
  }
  events.push(...world.finish());
  return { events, samples };
};

describe("examples/small-town", () => {
  it("declares no dynamics, so the browser entry accepts it", () => {
    const { simfile, warnings } = parseSimfileSource(source, { files });
    assert.equal(simfile.dynamics, undefined);
    assert.deepEqual(warnings, []);
  });

  it("steps in the browser exactly like the native batch trace", () => {
    const browser = stepAll();
    const native = runSimfileTrace(parseSimfileSource(source, { files }).simfile, { runId: "small-town", seed: "small-town-1", ticks: TICKS });
    assert.deepEqual(browser.events.map(stableStringify), native.events.map(stableStringify));
    assert.deepEqual(browser.samples.map(stableStringify), native.samples.map(stableStringify));
    assert.deepEqual(stepAll().samples.map(stableStringify), browser.samples.map(stableStringify));
  });

  it("walked without routes exactly as it did with hand-written walking routes", async () => {
    // fixtures/maps/small-town-routes is this town before its walks were derived from the map,
    // fixtures/maps/small-town-walks the town with derived walks, before its commuters held goals.
    const [before, walks] = await Promise.all(["routes", "walks"].map((name) => readFile(path.join(root, `fixtures/maps/small-town-${name}/Simfile`), "utf8")));
    const walkOnly = new Set(["cafe-park", "elm-market", "elm-works", "mill-cafe", "mill-market", "oak-market", "rose-market"]);
    const unnamed = (value: unknown): unknown => Array.isArray(value) ? value.map(unnamed)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).filter(([k, v]) => !(k === "route" && walkOnly.has(v as string))).map(([k, v]) => [k, unnamed(v)]))
        : value;
    const trace = (text: string) => runSimfileTrace(parseSimfileSource(text, { files }).simfile, { runId: "small-town", seed: "small-town-1", ticks: TICKS });
    const [now, then] = [trace(walks!), unnamed(trace(before!)) as ReturnType<typeof trace>];
    assert.deepEqual(Object.keys(parseSimfileSource(source, { files }).simfile.routes).sort(), ["library-works", "oak-works", "rose-library"]);
    assert.deepEqual(now.events.map(stableStringify), then.events.map(stableStringify));
    assert.deepEqual(now.samples.map(stableStringify), then.samples.map(stableStringify));
  });

  it("boards and sets down tram riders, and every resident who sets out arrives", () => {
    const { events } = stepAll();
    const of = (kind: string) => events.filter((event) => event.kind === kind).map((event) => event.actor).sort();
    assert.deepEqual(of("service.boarded"), ["cy", "dee", "hal"]);
    assert.deepEqual(of("service.alighted"), ["cy", "dee", "hal"]);
    const left = of("presence.left");
    assert.equal(left.length, 10);
    const arrivedLater = events.filter((event) => event.kind === "presence.arrived" && (event.sim_time ?? 0) > 0);
    assert.deepEqual(arrivedLater.map((event) => event.actor).sort(), left);
    const commuters = ["cy", "dee", "fox", "hal"];
    for (const event of events.filter((candidate) => candidate.kind === "presence.left")) {
      const cause = events.find((candidate) => candidate.event_id === event.cause_event_ids?.[0]);
      if (commuters.includes(event.actor!)) {
        assert.equal((event.payload as { policy?: string }).policy, "commuter", `${event.actor} leaves when its own policy decides`);
        assert.equal(cause?.kind, "clock.sync");
      } else assert.equal(cause?.kind, "rule.fired", `${event.actor} leaves because a rule fired`);
    }
  });

  it("runs its commuters from goals, not commute rules, and each one meets its goal", () => {
    const { simfile } = parseSimfileSource(source, { files });
    const moved = Object.values(simfile.rules).flatMap((rule) => rule.do.flatMap((action) => action.action === "move" ? [action.agent] : []));
    assert.deepEqual(moved.filter((agent) => ["cy", "dee", "fox", "hal"].includes(agent)), []);
    const outcomes = stepAll().events.filter((event) => event.kind.startsWith("goal."));
    assert.deepEqual(outcomes.map((event) => `${event.kind} ${event.actor}`).sort(), ["goal.met cy", "goal.met dee", "goal.met fox", "goal.met hal"]);
  });

  it("runs both trams one way round the ring, never backing up", () => {
    const { samples } = stepAll();
    const center: [number, number] = [100, 70];
    const angle = (at: readonly number[]) => Math.atan2(at[2]! - center[1], at[0]! - center[0]);
    for (const id of ["tram-1", "tram-2"]) {
      let turned = 0;
      let last: number | undefined;
      for (const sample of samples) {
        const body = sample.bodies?.find((candidate) => candidate.id === id);
        assert.ok(body, `${id} is sampled every tick`);
        for (const at of body.trail ?? [body.at]) {
          const now = angle(at);
          if (last !== undefined) {
            const step = Math.atan2(Math.sin(now - last), Math.cos(now - last));
            assert.ok(step >= -1e-9, `${id} never runs backwards round the ring`);
            turned += step;
          }
          last = now;
        }
      }
      assert.ok(turned > Math.PI * 4, `${id} makes at least two laps in ${TICKS} ticks`);
    }
  });

  it("draws each tram bending with the rails and turning smoothly, as the website and the console place it", () => {
    const { simfile } = parseSimfileSource(source, { files });
    const plan = buildViewerPlan(simfile)!;
    const track = trackPath(plan.lines.find((line) => line.id === "ring")!.track);
    const length = plan.bodies.find((body) => body.id === "tram-1")!.size[0];
    const trace = runSimfileTrace(simfile, { runId: "small-town", seed: "small-town-1", ticks: TICKS });
    // The website reads the engine's own samples; the console reads the viewer plan's thinned trails.
    const website = trace.samples.map((sample) => new Map((sample.bodies ?? []).map((body) =>
      [body.id, (body.trail && body.trail.length > 1 ? body.trail : [body.at]).map((p) => [p[0], p[2], p[3]] as const)])));
    const consoleTrails = buildViewerPlanSamples(simfile, trace)!.map((sample) => new Map(sample.bodies.map((body) => [body.id, body.trail])));
    const frames = 40;
    for (const [name, samples] of [["website", website], ["console", consoleTrails]] as const) {
      for (const id of ["tram-1", "tram-2"]) {
        let last: { headings: number[]; s: number } | undefined;
        let worst = 0;
        for (const sample of samples) {
          const trail = sample.get(id)!;
          for (let k = 0; k < frames; k += 1) {
            // Both renderers move a body linearly between trail points and face it as the later point does.
            const f = (k + 1) / frames;
            const at = Math.min(trail.length - 1, f * (trail.length - 1));
            const i = Math.max(1, Math.ceil(at));
            const a = trail[Math.max(0, i - 1)]!;
            const b = trail[Math.min(trail.length - 1, i)]!;
            const t = trail.length > 1 ? at - (i - 1) : 1;
            const pose: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            const sections = vehicleSections(track, pose, b[2], length);
            assert.ok(sections, `${name}: ${id} stays on the track`);
            for (const section of sections) {
              for (const end of [section.rear, section.front]) assert.ok(projectOnTrack(track, end).distance < 1e-6, `${name}: ${id} has each section on the rails`);
            }
            const headings = sections.map(sectionHeading);
            const s = projectOnTrack(track, pose).s;
            if (last) {
              const moved = ((s - last.s) % track.length + track.length) % track.length;
              assert.ok(moved < track.length / 2, `${name}: ${id} never runs backwards`);
              headings.forEach((h, j) => { worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(h - last!.headings[j]!), Math.cos(h - last!.headings[j]!)))); });
            }
            last = { headings, s };
          }
        }
        assert.ok(worst < 0.1, `${name}: ${id} turns at most ${worst} rad between frames, never snapping or flipping`);
      }
    }
  });
});
