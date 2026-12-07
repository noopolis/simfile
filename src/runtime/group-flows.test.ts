import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GroupFlows, linkBetween, stepSpaced, visualPeople, type FlowBuild, type FlowLink, type FlowNode } from "./group-flows.js";

const street = (count: number): FlowBuild => {
  const nodes: FlowNode[] = [{ x: 0, z: 0 }, { x: 40, z: 0 }];
  const links: FlowLink[] = [linkBetween(nodes[0]!, nodes[1]!, 0, 1, 0.8, "dam")];
  return { nodes, links, packets: [{ id: "locals", count, route: [0, 1], speed: 1.2, spacing: 0.8 }] };
};

describe("group flows", () => {
  it("keeps the same outcome when only the camera changes", () => {
    const build = street(80);
    const left = new GroupFlows(build);
    const right = new GroupFlows(build);
    left.setObservers([{ id: "probe", x: 10, z: 0, radius: 12 }]);
    right.setObservers([{ id: "probe", x: 10, z: 0, radius: 12 }]);
    for (let tick = 0; tick < 8; tick += 1) {
      const a = left.step();
      const b = right.step();
      const camA = { minX: 0, maxX: 10, minZ: -5, maxZ: 5 };
      const camB = { minX: 20, maxX: 40, minZ: -5, maxZ: 5 };
      visualPeople(build, a.loads, camA, 7, 500);
      visualPeople(build, b.loads, camB, 7, 500);
      assert.equal(left.digest(), right.digest());
    }
  });

  it("matches single-file queues and crossing time beside an observer", () => {
    const build = street(40);
    const flows = new GroupFlows(build);
    flows.setObservers([{ id: "agent", x: 20, z: 0, radius: 30 }]);
    const offsets = new Float64Array(40);
    const length = build.links[0]!.length;
    let refCross = 0;
    for (let tick = 0; tick < 80 && (offsets[0] ?? 0) < length - 1e-6; tick += 1) {
      const ref = stepSpaced(offsets, 1.2, 0.8, length);
      const got = flows.step();
      assert.equal(got.queue, ref.queue, `queue at tick ${tick}`);
      refCross = tick + 1;
    }
    const done = flows.step();
    assert.ok(Math.abs(done.crossingTicks - refCross) <= 1, `crossing ${done.crossingTicks} vs ${refCross}`);
  });

  it("stays indoors until the departure tick and stops on arrival", () => {
    const build = street(10);
    build.packets[0]!.departTick = 3;
    const flows = new GroupFlows(build);
    assert.equal(flows.step().travelling, 0);
    assert.equal(flows.step().travelling, 0);
    assert.equal(flows.step().travelling, 0);
    assert.equal(flows.step().travelling, 10);
    const length = build.links[0]!.length;
    let seen = 0;
    for (let tick = 0; tick < 80 && seen < 10; tick += 1) seen = flows.step().travelling > 0 ? seen : 10;
    for (let tick = 0; tick < 5; tick += 1) assert.equal(flows.step().travelling, 0, `still out after arrival ${tick} length ${length}`);
  });

  it("steps 50k then 100k as counts, and reports 500k", () => {
    const time = (people: number, packets: number): number => {
      const nodes: FlowNode[] = [{ x: 0, z: 0 }, { x: 80, z: 0 }];
      const links = [linkBetween(nodes[0]!, nodes[1]!, 0, 1, 0.8, "way")];
      const each = Math.floor(people / packets);
      const build: FlowBuild = {
        nodes, links,
        packets: Array.from({ length: packets }, (_, i) => ({ id: `p${i}`, count: each, route: [0, 1], speed: 1.2, spacing: 0.8 }))
      };
      const flows = new GroupFlows(build);
      const started = performance.now();
      for (let tick = 0; tick < 20; tick += 1) flows.step();
      return (performance.now() - started) / 20;
    };
    const pilot = time(50_000, 500);
    assert.ok(pilot < 34, `50k pilot ${pilot.toFixed(2)} ms/step`);
    const city = time(100_000, 800);
    assert.ok(city < 34, `100k ${city.toFixed(2)} ms/step`);
    const before = process.memoryUsage().heapUsed;
    const wide = time(500_000, 2000);
    const heap = process.memoryUsage().heapUsed - before;
    assert.ok(wide < 34, `500k ${wide.toFixed(2)} ms/step`);
    assert.ok(heap < 256 * 1024 * 1024, `500k heap grew ${heap} bytes`);
    console.log(`group-flows ms/step pilot50k=${pilot.toFixed(3)} amsterdam100k=${city.toFixed(3)} node500k=${wide.toFixed(3)} heapDelta=${heap}`);
  });
});
