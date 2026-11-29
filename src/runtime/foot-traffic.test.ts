import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { runSimfileTrace } from "./trace-run.js";
import type { TransitSample } from "./types.js";

const spacing = 0.65;
const nodes: BodyPose[] = [
  [-4, 0, 0, 0],
  [0, 0, 0, 0],
  [3, 2, 0, 0],
  [7, 2, 0, 0],
  [-4, 0, -2, 0],
  [-4, 0, 2, 0],
  [7, 2, 2, 0],
  [10, 2, 0, 0],
  [10, 2, -2, 0],
  [10, 2, 2, 0]
];
const links: NavigationSpec["links"] = [];
for (const [a, b, section] of [
  [0, 1, "lower"],
  [1, 2, "flight"],
  [2, 3, "upper"],
  [4, 0, "west"],
  [5, 0, "east"],
  [6, 3, "south"],
  [3, 7, "office"],
  [3, 8, "office"],
  [3, 9, "office"]
] as const)
  links.push([a, b, section], [b, a, section]);

function authored() {
  const via = [
    [0, 0],
    [0.22, 1],
    [0.48, 2],
    [0.78, 3],
    [1, 7]
  ];
  const route = {
    from: "below",
    to: "above",
    travel_ticks: 7,
    walk: {
      via,
      by_agent: {
        birch: {
          via: [
            [0, 4],
            [0.14, 0],
            [0.32, 1],
            [0.53, 2],
            [0.78, 3],
            [1, 8]
          ]
        },
        cedar: {
          via: [
            [0, 5],
            [0.14, 0],
            [0.32, 1],
            [0.53, 2],
            [0.78, 3],
            [1, 9]
          ]
        },
        iris: {
          via: [
            [0, 0],
            [0.3, 1],
            [0.6, 2],
            [0.85, 3],
            [1, 6]
          ]
        }
      }
    }
  };
  return {
    simfile_version: "0.1",
    name: "shared-stairs",
    clock: { seed: "seed", tick: "1m" },
    places: { below: {}, above: {} },
    presence: { alder: "below", birch: "below", cedar: "below", iris: "above" },
    routes: { stairs: route },
    navigation: { nodes, links, foot_spacing: spacing, single_file: ["flight"] },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: [
          { action: "move", route: "stairs", agent: "alder", with: ["birch", "cedar"], to: "above" },
          { action: "move", route: "stairs", agent: "iris", to: "below" }
        ]
      }
    }
  };
}

const near = (a: BodyPose, b: BodyPose) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function position(sample: TransitSample, t: number): BodyPose | undefined {
  if (!sample.trail || !sample.trailTimes || !sample.at) return sample.at;
  if (t < sample.trailTimes[0]) return;
  const i = sample.trailTimes.findIndex((v) => v >= t);
  if (i <= 0) return sample.trail[i === 0 ? 0 : sample.trail.length - 1];
  const k = (t - sample.trailTimes[i - 1]) / (sample.trailTimes[i] - sample.trailTimes[i - 1]);
  return sample.trail[i - 1].map((v, j) => v + (sample.trail![i][j] - v) * k) as BodyPose;
}

test("opposing traffic clears a shared staircase and each person in a walking party occupies a distinct space", () => {
  const spec = authored(),
    source = JSON.stringify(spec),
    options = { runId: "stairs", seed: "s", ticks: 40 };
  const session = createBrowserWorld(source, options),
    frames = [];
  while (!session.done) frames.push(session.step());
  const trace = runSimfileTrace(parseSimfileSource(source).simfile, options);
  assert.deepEqual(
    trace.samples,
    frames.map((f) => f.sample)
  );
  assert.deepEqual(trace.events, [...frames.flatMap((f) => f.events), ...session.finish()]);
  const arrivals = trace.events.filter((e) => e.kind === "presence.arrived" && (e.payload as { tick: number }).tick > 0);
  assert.equal(arrivals.length, 4, JSON.stringify(frames.at(-1)!.sample.transit.map((s) => [s.agent, s.progress, s.at])));
  assert.ok(new Set(arrivals.map((e) => (e.payload as { tick: number }).tick)).size > 1);
  assert.ok(
    trace.samples
      .flatMap((s) => s.transit)
      .some((a) => a.motion?.some((v, i, all) => i > 0 && all[i - 1] === v) && (a.progress ?? 0) > 0)
  );
  for (const sample of trace.samples)
    for (let part = 0; part <= 48; part++) {
      const feet = sample.transit.map((a) => [a.agent, position(a, part / 48)] as const);
      for (const [i, [id, a]] of feet.entries())
        for (const [other, b] of feet.slice(i + 1))
          if (a && b) assert.ok(near(a, b) >= spacing - 1e-6, `tick ${sample.tick}.${part} ${id}/${other} ${near(a, b)}`);
      const onStairs = feet.filter(([, p]) => p && p[1] > 0.05 && p[1] < 1.95);
      assert.ok(!onStairs.some(([id]) => id === "iris") || onStairs.length === 1);
    }
});

function transfer(privateBody: boolean) {
  const p: BodyPose[] = [
    [0, 0, 0, 0],
    [2, 0, 0, 0],
    [5, 0, 0, 0],
    [11, 0, 0, 0],
    [15, 0, 0, 0],
    [2, 0, 3, 0],
    [15, 0, 3, 0],
    [18, 0, 0, 0]
  ];
  const edges: NavigationSpec["links"] = [];
  for (const [a, b] of [
    [0, 1],
    [1, 2],
    [5, 1],
    [3, 4],
    [4, 6],
    [4, 7]
  ])
    edges.push([a, b], [b, a]);
  const access = {
    via: [
      [0, 0],
      [0.4, 1],
      [1, 2]
    ],
    by_agent: {
      b: {
        via: [
          [0, 5],
          [0.5, 1],
          [1, 2]
        ]
      }
    }
  };
  const exit = {
    via: [
      [0, 3],
      [0.6, 4],
      [1, 7]
    ],
    by_agent: {
      b: {
        via: [
          [0, 3],
          [0.55, 4],
          [1, 6]
        ]
      }
    }
  };
  const bay = { place: "origin", size: [1, 0.6, 1], at: p[2] };
  const leg = privateBody
    ? {
        clearance: {
          a: {
            body: "car",
            access,
            exit,
            path: [
              [0, ...p[2]],
              [0.3, ...p[2]],
              [0.7, ...p[3]],
              [1, ...p[3]]
            ]
          }
        }
      }
    : {
        ride: { line: "rail", board: "platform", alight: "depot", access_ticks: 2, exit_ticks: 2, access, exit }
      };
  const service = {
    rail: {
      mode: "train",
      stops: [
        {
          id: "depot",
          dwell_ticks: 7,
          travel_ticks: 2,
          path: [
            [0, ...p[3]],
            [1, ...p[2]]
          ]
        },
        {
          id: "platform",
          dwell_ticks: 3,
          travel_ticks: 2,
          path: [
            [0, ...p[2]],
            [1, ...p[3]]
          ]
        }
      ]
    }
  };
  return {
    simfile_version: "0.1",
    name: "shared-transfers",
    clock: { seed: "feet", tick: "1m" },
    navigation: { nodes: p, links: edges, foot_spacing: spacing },
    places: { origin: {}, destination: {} },
    presence: { a: "origin", b: "origin" },
    bodies: privateBody ? { car: bay } : { train: { size: [2, 1, 1], at: p[3], service: { line: "rail", start: "depot" } } },
    ...(!privateBody && { services: service }),
    routes: { trip: { from: "origin", to: "destination", direction: "one_way", travel_ticks: 5, ...leg } },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: [{ action: "move", agent: "a", with: ["b"], route: "trip", to: "destination" }]
      }
    }
  };
}

test("a waiting rider occupies the common stop until boarding frees it for the next traveler", () => {
  const source = JSON.stringify(transfer(false)),
    config = { runId: "station", seed: "test", ticks: 25 };
  const trace = runSimfileTrace(parseSimfileSource(source).simfile, config);
  const waiting = trace.samples.find(
    (s) => s.transit.some((a) => a.stage === "waiting") && s.transit.some((a) => a.navigation === "crowded")
  );
  assert.ok(waiting);
  const [a, b] = waiting.transit;
  assert.ok(near(a.at!, b.at!) >= spacing - 1e-6);
  const boarded = trace.events.filter((e) => e.kind === "service.boarded");
  assert.equal(boarded.length, 2);
  assert.ok(boarded[0].sim_time < boarded[1].sim_time);
  assert.deepEqual(trace.samples.at(-1)!.occupancy.destination, ["a", "b"]);
  for (const sample of trace.samples) {
    const [a, b] = sample.transit;
    if (a?.at && b?.at) assert.ok(near(a.at, b.at) >= spacing - 1e-6);
  }
});

test("a private party reaches its parked vehicle separately and leaves by distinct foot routes", () => {
  const source = JSON.stringify(transfer(true)),
    config = { runId: "car", seed: "test", ticks: 16 };
  const trace = runSimfileTrace(parseSimfileSource(source).simfile, config);
  assert.deepEqual(
    trace.samples[0].transit.map((a) => a.at?.slice(0, 3)),
    [
      [0, 0, 0],
      [2, 0, 3]
    ]
  );
  assert.deepEqual(trace.samples.at(-1)!.occupancy.destination, ["a", "b"]);
  const departure = trace.samples.find((s) => (s.bodies?.[0].at[0] ?? 0) > 5.00001);
  assert.ok(departure);
  assert.ok(
    trace.samples.some(
      (s) =>
        s.transit.some((a) => a.footStage === "egress") ||
        s.transit.some((a) => a.footSegments?.some((p) => p.stage === "egress"))
    )
  );
  const arrivals = trace.events.filter((e) => e.kind === "presence.arrived" && e.target === "destination");
  assert.deepEqual(
    arrivals.map((e) => (e.payload as { at: BodyPose }).at.slice(0, 3)).sort(),
    [
      [18, 0, 0],
      [15, 0, 3]
    ].sort()
  );
});

test("shared origins admit a person only when the entrance has room, and an old world keeps its original route", () => {
  const source = authored();
  for (const [i, id] of (["birch", "cedar"] as const).entries())
    source.routes.stairs.walk.by_agent[id] = {
      via: [
        [0, 0],
        [0.22, 1],
        [0.48, 2],
        [0.78, 3],
        [1, 8 + i]
      ]
    };
  const run = (spec: typeof source) =>
    runSimfileTrace(parseSimfileSource(JSON.stringify(spec)).simfile, { runId: "entry", seed: "s", ticks: 35 });
  const trace = run(source);
  const start = trace.samples[0].transit;
  assert.ok(start.filter((a) => a.awaitingEntry && !a.at).length >= 2);
  assert.equal(trace.samples.at(-1)!.occupancy.above.length, 3);
  const old = structuredClone(source);
  Object.assign(old.navigation, { foot_spacing: undefined, single_file: undefined });
  const baseline = run(old);
  assert.equal(baseline.samples[0].transit.filter((a) => a.at?.[0] === -4).length, 3);
  assert.ok(!baseline.samples.some((s) => s.transit.some((a) => a.awaitingEntry || a.navigation === "crowded")));
});

test("a service waits beyond its dwell while its exit is occupied, then passengers step off into real space", () => {
  const spec=transfer(false), n=spec.navigation.nodes.length;
  spec.navigation.nodes.push([11,0,-4,0]);
  spec.navigation.links.push([3,n,"bell"]);
  Object.assign(spec.navigation,{foot_starts:{host:3},changes:[{tick:24,section:"bell",closed:true},{tick:25,section:"bell",closed:false}]});
  Object.assign(spec.presence,{host:"destination"});
  Object.assign(spec.places,{elsewhere:{}});
  Object.assign(spec.routes,{leave:{from:"destination",to:"elsewhere",direction:"one_way",travel_ticks:1,
    walk:{via:[[0,3],[1,n]]}}});
  Object.assign(spec.rules,{vacate:{when:{event:"navigation.opened",target:"bell"},fire:"once",
    do:[{action:"move",agent:"host",route:"leave",to:"elsewhere"}]}});
  const session=createBrowserWorld(JSON.stringify(spec),{runId:"platform-exit",ticks:35}), frames=[];
  while(!session.done) frames.push(session.step());
  assert.equal(frames[23].sample.bodies![0].stop,"depot");
  assert.deepEqual(frames[23].sample.bodies![0].passengers,["a","b"]);
  assert.ok(frames[23].sample.transit.every(a=>a.awaitingEntry && a.stage==="riding" && a.body==="train"));
  assert.ok(frames.some(f=>f.sample.transit.some(a=>a.stage==="egress" && a.exitBody==="train" && (a.trailTimes?.[0]??0)>0)));
  assert.deepEqual(frames.at(-1)!.sample.occupancy.destination,["a","b"]);
});
