import assert from "node:assert/strict";
import test from "node:test";
import { footLane, footPosition } from "./foot-lanes.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import type { BodyPose, NavigationGates, NavigationSpec } from "../schema/movement.js";

// Two landings feed one folded stair. An upper room reaches it from a much
// longer corridor than the lower room. Both must participate in its admission.
test("a narrow switchback coordinates short and long approaches to the same stairwell", () => {
  const nodes: BodyPose[] = [
    [-24, 4, 0, 0],
    [0, 4, 0, 0],
    [2, 2, 0, 0],
    [2, 2, 0.8, 0],
    [0, 2, 0.8, 0],
    [0, 2, 0, 0],
    [2, 0, 0, 0],
    [6, 0, 0, 0],
    [0, 2, 3, 0],
    [0, 2, 1.4, 0],
    [6, 0, 2, 0]
  ];
  const paths = [
    [0, 1, 2, 3, 4, 5, 6, 7],
    [8, 9, 4, 5, 6, 10]
  ];
  const links = new Map<string, NavigationSpec["links"][number]>();
  const via: NavigationGates[] = paths.map((path) => {
    let distance = 0;
    const stations = path.map((node, i) => {
      if (i) {
        const previous = path[i - 1],
          a = nodes[previous],
          b = nodes[node];
        distance += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const stair = (previous >= 1 && previous <= 5 && node >= 2 && node <= 6) || previous === 9;
        links.set(previous + "/" + node, stair ? [previous, node, "fold"] : [previous, node]);
      }
      return [distance, node];
    });
    return stations.map(([n, id]) => [n / distance, id]);
  });
  const world = new NavigationWorld({
    nodes,
    links: [...links.values()],
    foot_spacing: 0.5,
    single_file: ["fold"],
    foot_starts: { upper: 0, lower: 8 }
  });
  const upper = new FootJourney(world, { via: via[0] }, false, 4, "upper", "rest");
  const lower = new FootJourney(world, { via: via[1] }, false, 2, "lower", "rest");
  const admission = footLane(upper.trip, world).gates.find((g) => g.approach);
  assert.ok(admission && admission.start > 0);
  assert.ok(footLane(lower.trip, world).gates.some((g) => g.section === admission.section && g.start === 0));
  for (let tick = 1; tick <= 18 && !(upper.done && lower.done); tick++) {
    world.feet!.begin(tick);
    upper.advance(48);
    lower.advance(48);
  }
  assert.equal(upper.done && lower.done, true);
  assert.deepEqual(upper.pose.at!.slice(0, 3), nodes[7].slice(0, 3));
  assert.deepEqual(lower.pose.at!.slice(0, 3), nodes[10].slice(0, 3));
});

test("several pedestrians can file along a straight flight at the same time", () => {
  const nodes: BodyPose[] = [
    [-3, 0, -2, 0],
    [-3, 0, 2, 0],
    [0, 0, 0, 0],
    [10, 5, 0, 0],
    [13, 5, -2, 0],
    [13, 5, 2, 0]
  ];
  const world = new NavigationWorld({
    nodes,
    links: [
      [0, 2],
      [1, 2],
      [2, 3, "stair"],
      [3, 4],
      [3, 5]
    ],
    single_file: ["stair"],
    foot_spacing: 0.65,
    foot_starts: { a: 0, b: 1 }
  });
  const walkers = [0, 1].map(
    (id) =>
      new FootJourney(
        world,
        {
          via: [
            [0, id],
            [0.15, 2],
            [0.85, 3],
            [1, 4 + id]
          ]
        },
        false,
        19,
        id ? "b" : "a",
        "rest"
      )
  );
  let sharing = false;
  for (let tick = 1; tick <= 40 && walkers.some((w) => !w.done); tick++) {
    world.feet!.begin(tick);
    walkers.forEach((w) => w.advance(48));
    const [a, b] = walkers.map((w) => w.pose.at!);
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 0.65 - 1e-8);
    if ([a, b].every((at) => at[1] > 0.1 && at[1] < 4.9)) sharing = true;
  }
  assert.ok(sharing);
  assert.ok(walkers.every((w) => w.done));
});

test("wide 3-lane walkways and open crossing corners let opposing streams and an overtaker flow without exclusive corner gates", () => {
  const spacing = 0.65;
  const nodes: BodyPose[] = [
    [-2, 0, -1, 0],
    [-2, 0, 1, 0],
    [0, 0, 0, 0],
    [12, 0, 0, 0],
    [12, 0, 12, 0],
    [10, 0, 14, 0],
    [14, 0, 14, 0]
  ];
  const world = new NavigationWorld({
    nodes,
    links: [
      [0, 2, "entry-a"],
      [2, 0, "entry-a"],
      [1, 2, "entry-b"],
      [2, 1, "entry-b"],
      [2, 3, "sidewalk", { lanes: 3 }],
      [3, 2, "sidewalk", { lanes: 3 }],
      [3, 4, "crossing", { width: 1.5 }],
      [4, 3, "crossing", { width: 1.5 }],
      [4, 5, "exit-a"],
      [5, 4, "exit-a"],
      [4, 6, "exit-b"],
      [6, 4, "exit-b"]
    ],
    foot_spacing: spacing
  });
  const slow = new FootJourney(world, { via: [[0, 0], [0.1, 2], [0.5, 3], [0.9, 4], [1, 5]] }, false, 16, "slow", "rest");
  const fast = new FootJourney(world, { via: [[0, 1], [0.1, 2], [0.5, 3], [0.9, 4], [1, 6]] }, false, 8, "fast", "rest");
  const opposing = new FootJourney(world, { via: [[0, 5], [0.1, 4], [0.5, 3], [0.9, 2], [1, 0]] }, false, 10, "opposing", "release");

  const lane = footLane(slow.trip, world);
  // Open wide corners do not impose single-person exclusive node gates.
  assert.equal(lane.gates.some((g) => g.section === "node:3" && g.exclusive), false);
  // 3-lane link provides ~1.10 * diameter lateral offset per side.
  const midCenter = footPosition(lane.side(0), 0.3);
  const midRight = footPosition(lane.side(1), 0.3);
  const lateralOffset = Math.hypot(midRight[0] - midCenter[0], midRight[2] - midCenter[2]);
  assert.ok(lateralOffset >= spacing * 1.0 && lateralOffset <= spacing * 1.2, `unexpected 3-lane offset ${lateralOffset}`);

  const walkers = [slow, fast, opposing];
  for (let tick = 1; tick <= 24 && walkers.some((w) => !w.done); tick++) {
    world.feet!.begin(tick);
    walkers.forEach((w) => w.advance(48));
    // A walker done at an undeclared spot has gone in, and is no longer on the street.
    const active = walkers.filter((w) => !w.done || w.isHeld).map((w) => w.pose.at).filter((at): at is BodyPose => !!at);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const d = Math.hypot(active[i][0] - active[j][0], active[i][1] - active[j][1], active[i][2] - active[j][2]);
        assert.ok(d >= spacing - 1e-6, `tick ${tick} overlap ${d}`);
      }
    }
  }
  assert.ok(walkers.every((w) => w.done), "all three walkers should finish smoothly");
});

test("slim lanes:1 and singleFile passages stay narrow with exclusive corner coordination", () => {
  const spacing = 0.65;
  const nodes: BodyPose[] = [
    [-4, 0, -1, 0],
    [-4, 0, 1, 0],
    [0, 0, 0, 0],
    [6, 0, 0, 0],
    [6, 0, 6, 0],
    [5, 0, 10, 0],
    [7, 0, 10, 0]
  ];
  const world = new NavigationWorld({
    nodes,
    links: [
      [0, 2, "plaza-a0"],
      [2, 0, "plaza-a0"],
      [1, 2, "plaza-a1"],
      [2, 1, "plaza-a1"],
      [2, 3, "hall", { lanes: 1 }],
      [3, 2, "hall", { lanes: 1 }],
      [3, 4, "door"],
      [4, 3, "door"],
      [4, 5, "plaza-b0"],
      [5, 4, "plaza-b0"],
      [4, 6, "plaza-b1"],
      [6, 4, "plaza-b1"]
    ],
    single_file: ["door"],
    foot_spacing: spacing
  });
  const a = new FootJourney(world, { via: [[0, 0], [0.2, 2], [0.5, 3], [0.8, 4], [1, 5]] }, false, 6, "a", "rest");
  const b = new FootJourney(world, { via: [[0, 6], [0.2, 4], [0.5, 3], [0.8, 2], [1, 1]] }, false, 6, "b", "rest");
  const lane = footLane(a.trip, world);
  assert.ok(lane.gates.some((g) => g.section === "node:3" && g.exclusive));
  // Slim link stays centered (zero lateral offset).
  const midCenter = footPosition(lane.side(0), 0.35);
  const midRight = footPosition(lane.side(1), 0.35);
  assert.ok(Math.hypot(midRight[0] - midCenter[0], midRight[2] - midCenter[2]) < 1e-9);
  for (let tick = 1; tick <= 40 && !(a.done && b.done); tick++) {
    world.feet!.begin(tick);
    a.advance(48);
    b.advance(48);
    if (a.pose.at && b.pose.at) {
      const d = Math.hypot(a.pose.at[0] - b.pose.at[0], a.pose.at[1] - b.pose.at[1], a.pose.at[2] - b.pose.at[2]);
      assert.ok(d >= spacing - 1e-6, `tick ${tick} overlap ${d}`);
    }
  }
  assert.equal(a.done && b.done, true);
});

test("eight opposing pedestrians meeting at a 90-degree sidewalk and crossing corner clear without permanent stalls", () => {
  const spacing = 0.65;
  const nodes: BodyPose[] = [
    [-2, 0, -2, 0],
    [-2, 0, -0.7, 0],
    [-2, 0, 0.7, 0],
    [-2, 0, 2, 0],
    [0, 0, 0, 0],
    [10, 0, 0, 0],
    [10, 0, 10, 0],
    [8, 0, 12, 0],
    [9.3, 0, 12, 0],
    [10.7, 0, 12, 0],
    [12, 0, 12, 0]
  ];
  const world = new NavigationWorld({
    nodes,
    links: [
      [0, 4, "w0"],
      [4, 0, "w0"],
      [1, 4, "w1"],
      [4, 1, "w1"],
      [2, 4, "w2"],
      [4, 2, "w2"],
      [3, 4, "w3"],
      [4, 3, "w3"],
      [4, 5, "sidewalk", { lanes: 2 }],
      [5, 4, "sidewalk", { lanes: 2 }],
      [5, 6, "crossing", { lanes: 3 }],
      [6, 5, "crossing", { lanes: 3 }],
      [6, 7, "s0"],
      [7, 6, "s0"],
      [6, 8, "s1"],
      [8, 6, "s1"],
      [6, 9, "s2"],
      [9, 6, "s2"],
      [6, 10, "s3"],
      [10, 6, "s3"]
    ],
    foot_spacing: spacing
  });
  // Four walkers heading east then south, four walkers heading north then west, meeting at corner node 5.
  const walkers = [
    new FootJourney(world, { via: [[0, 0], [0.12, 4], [0.5, 5], [0.88, 6], [1, 7]] }, false, 12, "e0", "rest"),
    new FootJourney(world, { via: [[0, 1], [0.12, 4], [0.5, 5], [0.88, 6], [1, 8]] }, false, 10, "e1", "rest"),
    new FootJourney(world, { via: [[0, 2], [0.12, 4], [0.5, 5], [0.88, 6], [1, 9]] }, false, 11, "e2", "rest"),
    new FootJourney(world, { via: [[0, 3], [0.12, 4], [0.5, 5], [0.88, 6], [1, 10]] }, false, 9, "e3", "rest"),
    new FootJourney(world, { via: [[0, 7], [0.12, 6], [0.5, 5], [0.88, 4], [1, 0]] }, false, 11, "w0", "rest"),
    new FootJourney(world, { via: [[0, 8], [0.12, 6], [0.5, 5], [0.88, 4], [1, 1]] }, false, 10, "w1", "rest"),
    new FootJourney(world, { via: [[0, 9], [0.12, 6], [0.5, 5], [0.88, 4], [1, 2]] }, false, 12, "w2", "rest"),
    new FootJourney(world, { via: [[0, 10], [0.12, 6], [0.5, 5], [0.88, 4], [1, 3]] }, false, 9, "w3", "rest")
  ];
  // Corner miter preserves full lateral separation at the 90-degree bend instead of pinching inward.
  const lane = footLane(walkers[0].trip, world);
  const cornerCenter = footPosition(lane.side(0), 0.5);
  const cornerRight = footPosition(lane.side(1), 0.5);
  const cornerOffset = Math.hypot(cornerRight[0] - cornerCenter[0], cornerRight[2] - cornerCenter[2]);
  assert.ok(cornerOffset >= spacing * 0.85, `corner lateral offset should not pinch: ${cornerOffset}`);

  const stallStreak = new Map<FootJourney, number>();
  let maxStall = 0;
  for (let tick = 1; tick <= 40 && walkers.some((w) => !w.done); tick++) {
    const before = walkers.map((w) => w.trip.progressSteps);
    world.feet!.begin(tick);
    walkers.forEach((w) => w.advance(48));
    // A walker done at an undeclared spot has gone in, and is no longer on the street.
    const active = walkers.filter((w) => !w.done || w.isHeld).map((w) => w.pose.at).filter((at): at is BodyPose => !!at);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const d = Math.hypot(active[i][0] - active[j][0], active[i][1] - active[j][1], active[i][2] - active[j][2]);
        assert.ok(d >= spacing - 1e-6, `tick ${tick} overlap ${d}`);
      }
    }
    walkers.forEach((w, idx) => {
      if (w.done || !w.pose.at) {
        stallStreak.set(w, 0);
        return;
      }
      const next = Math.abs(w.trip.progressSteps - before[idx]) < 0.5 ? (stallStreak.get(w) ?? 0) + 1 : 0;
      stallStreak.set(w, next);
      if (next > maxStall) maxStall = next;
    });
  }
  assert.ok(
    walkers.every((w) => w.done),
    `all 8 walkers should finish smoothly (unfinished: ${walkers.filter((w) => !w.done).length}, maxStall: ${maxStall})`
  );
  assert.ok(maxStall <= 5, `no permanent stalls at corner (maxStall: ${maxStall})`);
});
