import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import { overlaps, sweptEnvelope } from "./clearance-geometry.js";
import { handoffCoarseToFull } from "./fidelity-handoff.js";
import { compileRuntime } from "./trace-compile.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { BodySample, TransitState } from "./types.js";

const assertNoOverlaps = (bodies: readonly BodySample[], sizes: Readonly<Record<string, BodySpec["size"]>>): void => {
  for (let i = 0; i < bodies.length; i += 1) {
    for (let j = i + 1; j < bodies.length; j += 1) {
      const a = bodies[i]!, b = bodies[j]!;
      const n = (a.trail || b.trail)?.length ?? 1;
      for (let k = 0; k < n; k += 1) {
        const poseA: BodyPose = a.trail?.[k] ?? a.at;
        const poseB: BodyPose = b.trail?.[k] ?? b.at;
        assert.equal(
          overlaps(sweptEnvelope(sizes[a.id]!, [poseA]), sweptEnvelope(sizes[b.id]!, [poseB])),
          false,
          `bodies ${a.id} and ${b.id} overlap at slice ${k}`
        );
      }
    }
  }
};

describe("coarse body handoff displacement and departure", () => {
  it("displaces opposing through-running dwelling bodies clear of each other's outgoing courses without deadlock", () => {
    const pi = Math.PI;
    const source = {
      simfile_version: "0.2",
      name: "opposing-shared-stop",
      clock: { seed: "opp-1", tick: "1s", sim_per_tick: "5s" },
      places: { west: {}, mid: {}, east: {} },
      services: {
        eastbound: {
          mode: "bus",
          stops: [
            { id: "w0", dwell_ticks: 1, travel_ticks: 6, path: [[0, 0, 0, 0, 0], [1, 80, 0, 0, 0]] },
            { id: "m0", dwell_ticks: 5, travel_ticks: 6, path: [[0, 80, 0, 0, 0], [1, 160, 0, 0, 0]] },
            { id: "e0", dwell_ticks: 5, travel_ticks: 6, path: [[0, 160, 0, 0, 0], [0.5, 80, 0, 20, pi], [1, 0, 0, 0, 0]] }
          ]
        },
        westbound: {
          mode: "bus",
          stops: [
            { id: "e1", dwell_ticks: 1, travel_ticks: 6, path: [[0, 160, 0, 0, pi], [1, 80, 0, 0, pi]] },
            { id: "m1", dwell_ticks: 5, travel_ticks: 6, path: [[0, 80, 0, 0, pi], [1, 0, 0, 0, pi]] },
            { id: "w1", dwell_ticks: 5, travel_ticks: 6, path: [[0, 0, 0, 0, pi], [0.5, 80, 0, -20, 0], [1, 160, 0, 0, pi]] }
          ]
        }
      },
      bodies: {
        bus_a: { at: [0, 0, 0, 0], size: [12, 2.4, 2.4], service: { line: "eastbound", start: "w0" } },
        bus_b: { at: [160, 0, 0, pi], size: [12, 2.4, 2.4], service: { line: "westbound", start: "e1" } }
      }
    };
    const { simfile } = parseSimfileSource(JSON.stringify(source));
    // Tick 1: both depart n0 / n2 toward n1 (6 ticks). Tick 7..11: both dwell at n1 facing +x and -x.
    // Tick 12: bus_a continues n1 -> n2 (+x) while bus_b continues n1 -> n0 (-x).
    const session = createSimfileTraceSession(simfile, { runId: "opp-1", seed: "opp-1", ticks: 35 });
    const seek = session.seek(9, { fidelity: "coarse" });
    assert.equal(seek.handoff?.ok, true, "handoff succeeds with zero overlaps");

    const busA0 = seek.sample.bodies!.find((b) => b.id === "bus_a")!;
    const busB0 = seek.sample.bodies!.find((b) => b.id === "bus_b")!;
    assert.equal(busA0.stop, "m0");
    assert.equal(busB0.stop, "m1");

    // Displaced bus_b must NOT sit in front of bus_a on bus_a's outgoing n1 -> n2 course.
    const sizes: Record<string, BodySpec["size"]> = { bus_a: [12, 2.4, 2.4], bus_b: [12, 2.4, 2.4] };
    const busAOutgoing = sweptEnvelope(sizes.bus_a, [[80, 0, 0, 0], [160, 0, 0, 0]]);
    assert.equal(
      overlaps(sweptEnvelope(sizes.bus_b, [busB0.at]), busAOutgoing),
      false,
      `displaced bus_b at [${busB0.at.join(", ")}] must not block bus_a's outgoing course n1 -> n2`
    );

    let busAReachedEast = false;
    let busBReachedWest = false;
    for (let t = 9; t < 25; t += 1) {
      const step = session.step();
      assertNoOverlaps(step.sample.bodies!, sizes);
      const ba = step.sample.bodies!.find((b) => b.id === "bus_a")!;
      const bb = step.sample.bodies!.find((b) => b.id === "bus_b")!;
      if (ba.stop === "e0") busAReachedEast = true;
      if (bb.stop === "w1") busBReachedWest = true;
    }
    assert.equal(busAReachedEast, true, "bus_a reached eastbound stop e0 without deadlocking");
    assert.equal(busBReachedWest, true, "bus_b reached westbound stop w1 without deadlocking");
  });

  it("pulls handoff-displaced private bodies with access and exit smoothly back onto course instead of sweeping the gap in slice 0", () => {
    const nodes: BodyPose[] = [
      [0, 0, 10, 0],   // 0: house
      [0, 0, 0, 0],    // 1: bay_a (start)
      [80, 0, 0, 0],   // 2: bay_b (dest)
      [80, 0, 10, 0],  // 3: office
      [-20, 0, 0, 0]   // 4: car_b initial park
    ];
    const carPath: ClearanceCourse = [
      [0, ...nodes[1]!],
      [0.25, ...nodes[1]!],
      [0.75, ...nodes[2]!],
      [1, ...nodes[2]!]
    ];
    const source = {
      simfile_version: "0.2",
      name: "displaced-access-exit",
      clock: { seed: "dae-1", tick: "1s", sim_per_tick: "5s" },
      places: { home: { at: 0 }, work: { at: 3 } },
      navigation: {
        nodes,
        links: [
          [0, 1, "walk_in"],
          [1, 2, "road"],
          [2, 3, "walk_out"],
          [4, 1, "approach"]
        ]
      },
      bodies: {
        blocker: { at: nodes[1], size: [6, 2.2, 1.8], place: "home" },
        car: { at: nodes[4], size: [6, 2.2, 1.8], place: "home" }
      },
      routes: {
        drive_both: {
          from: "home",
          to: "work",
          direction: "one_way",
          travel_ticks: 4,
          mode: "car",
          clearance: {
            alice: {
              body: "car",
              path: carPath,
              via: [[0.25, 1], [0.75, 2]],
              access: { via: [[0, 0], [1, 1]] },
              exit: { via: [[0, 2], [1, 3]] }
            }
          }
        },
        drive_exit_only: {
          from: "home",
          to: "work",
          direction: "one_way",
          travel_ticks: 4,
          mode: "car",
          clearance: {
            bob: {
              body: "car",
              path: [[0, ...nodes[1]!], [0.75, ...nodes[2]!], [1, ...nodes[2]!]],
              via: [[0, 1], [0.75, 2]],
              exit: { via: [[0, 2], [1, 3]] }
            }
          }
        }
      },
      presence: { alice: "home", bob: "home" }
    };

    const runCase = (routeName: "drive_both" | "drive_exit_only", actor: "alice" | "bob") => {
      const { simfile } = parseSimfileSource(JSON.stringify(source));
      const runtime = compileRuntime(simfile);
      const clearance = runtime.clearance!;
      const transit = new Map<string, TransitState>();

      // Put `car` on top of `blocker` in coarse mode, then hand off so `car` gets handoffDisplaced.
      clearance.enterCoarse(0, transit);
      const carView = clearance.bodiesForHandoff().bodies.get("car")!;
      carView.at = [...nodes[1]!];
      const ho = handoffCoarseToFull({ tick: 1, simfile, clearance, presence: { [actor]: "home" }, transit });
      assert.equal(ho.ok, true);
      assert.equal(carView.handoffDisplaced, true, `${routeName}: car was displaced at handoff`);

      const displacedAt: BodyPose = [...carView.at];
      const gap = Math.hypot(displacedAt[0] - nodes[1]![0], displacedAt[2] - nodes[1]![2]);
      assert.ok(gap >= 2.5, `${routeName}: expected significant displacement gap, got ${gap}`);

      // Move blocker out of the way so bay_a is free when car departs.
      const blockerView = clearance.bodiesForHandoff().bodies.get("blocker")!;
      blockerView.at = [0, 0, -30, 0];
      blockerView.footprint = sweptEnvelope(blockerView.size, [blockerView.at]);

      const route = simfile.routes![routeName]!;
      const binding = route.clearance![actor]!;
      transit.set(actor, { agent: actor, from: "home", to: "work", route: routeName, arrivalTick: 5, progress: 0 });
      assert.equal(clearance.depart(binding, false, "home", "work", 1, route.travel_ticks, [actor]), true);

      let maxSliceJump = 0;
      let arrived = false;
      for (let tick = 2; tick <= 12; tick += 1) {
        clearance.advance(tick, transit, tick * 5, {});
        const sample = clearance.sample().find((b) => b.id === "car")!;
        if (sample.trail && sample.trail.length > 1) {
          for (let i = 1; i < sample.trail.length; i += 1) {
            const p0 = sample.trail[i - 1]!, p1 = sample.trail[i]!;
            const stepDist = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
            if (stepDist > maxSliceJump) maxSliceJump = stepDist;
          }
        }
        const tr = transit.get(actor)!;
        if (tr.progress !== undefined && tr.progress >= 1) {
          arrived = true;
          break;
        }
      }
      assert.equal(arrived, true, `${routeName}: car completed trip including foot legs`);
      // Driving 80m in 2 ticks is ~0.83m/slice; sweeping the displacement gap in slice 0 would jump >= gap!
      assert.ok(
        maxSliceJump < gap * 0.5,
        `${routeName}: max single-slice jump (${maxSliceJump.toFixed(2)}m) must not sweep the ${gap.toFixed(2)}m displacement gap in slice 0`
      );
    };

    runCase("drive_both", "alice");
    runCase("drive_exit_only", "bob");
  });
});
