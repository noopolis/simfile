import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Point } from "./geometry.js";
import {
  placeOnTrack, pointOnTrack, projectOnTrack, sectionCount, sectionHeading, sectionsOnTrack, trackDirection, trackPath, vehicleSections,
} from "./track.js";

/** A one-way loop round a 180 by 120 block with 18 metre curves, in legs from stop to stop, as the example town lays it. */
const loopLegs = (): Point[][] => {
  const arc = (cx: number, cy: number, from: number): Point[] =>
    Array.from({ length: 13 }, (_, i) => [cx + 18 * Math.cos((from + i * 7.5) * Math.PI / 180), cy + 18 * Math.sin((from + i * 7.5) * Math.PI / 180)] as Point);
  const ring: Point[] = [[28, 10], [60, 10], ...arc(172, 28, -90), [190, 70], ...arc(172, 112, 0), [100, 130], ...arc(28, 112, 90), [10, 70], ...arc(28, 28, 180)];
  const stops = [1, 16, 31, 46];
  return stops.map((at, i) => {
    const to = stops[(i + 1) % stops.length]!;
    return to > at ? ring.slice(at, to + 1) : [...ring.slice(at), ...ring.slice(1, to + 1)];
  });
};

const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

describe("vehicles on a track", () => {
  const track = trackPath(loopLegs());

  it("joins a line's legs into one closed path with its arc length", () => {
    assert.equal(track.closed, true);
    const perimeter = 2 * (144 + 84) + 2 * Math.PI * 18;
    assert.ok(Math.abs(track.length - perimeter) < 0.5, `${track.length} is about ${perimeter}`);
    assert.deepEqual(pointOnTrack(track, track.length + 5), pointOnTrack(track, 5));
    assert.deepEqual(pointOnTrack(track, -5), pointOnTrack(track, track.length - 5));
    const open = trackPath([[[0, 0], [10, 0]], [[10, 0], [10, 10]]]);
    assert.equal(open.closed, false);
    assert.deepEqual(pointOnTrack(open, 50), [10, 10]);
  });

  it("finds where a reported position lies along the track", () => {
    const s = 37.5;
    const found = projectOnTrack(track, pointOnTrack(track, s));
    assert.ok(Math.abs(found.s - s) < 1e-9 && found.distance < 1e-9);
    assert.equal(placeOnTrack(track, [100, 70], 0), undefined, "a point in the middle of the block is off the track");
    assert.equal(placeOnTrack(track, [40, 10], 0)?.forward, 1);
    assert.equal(placeOnTrack(track, [40, 10], Math.PI)?.forward, -1);
  });

  it("sets each section's two ends on the rails, a joint apart", () => {
    assert.equal(sectionCount(27), 3);
    assert.equal(sectionCount(4), 1);
    for (let s = 0; s < track.length; s += 3.7) {
      const sections = sectionsOnTrack(track, s, 27, 3, 0.6);
      assert.equal(sections.length, 3);
      for (const section of sections) {
        for (const end of [section.rear, section.front]) assert.ok(projectOnTrack(track, end).distance < 1e-9, `end ${end} is on the track`);
        const chord = Math.hypot(section.front[0] - section.rear[0], section.front[1] - section.rear[1]);
        assert.ok(chord <= 8.6 + 1e-9 && chord > 8.2, `a section spans its own length along the rails, not ${chord}`);
      }
    }
  });

  it("turns every section smoothly round the curves and across the loop's seam, never flipping", () => {
    // Two laps at 0.25 m a frame: a tram at 15 m/s drawn at 60 frames a second.
    let previous: number[] | undefined;
    let worst = 0;
    for (let s = 0; s <= track.length * 2; s += 0.25) {
      const headings = sectionsOnTrack(track, s, 27).map(sectionHeading);
      if (previous) headings.forEach((h, i) => { worst = Math.max(worst, turn(previous![i]!, h)); });
      previous = headings;
    }
    assert.ok(worst < 0.03, `the largest turn between frames is ${worst} rad`);
  });

  it("keeps the leading section leading: it faces the way the track runs, or the other way when reversed", () => {
    const s = 40;
    const ahead = trackDirection(track, s);
    const forward = sectionsOnTrack(track, s, 27, 3, 0.6, 1);
    const backward = sectionsOnTrack(track, s, 27, 3, 0.6, -1);
    assert.ok(turn(sectionHeading(forward[2]!), ahead) < 1e-9);
    assert.ok(turn(sectionHeading(backward[2]!), ahead + Math.PI) < 1e-9);
    assert.deepEqual(vehicleSections(track, pointOnTrack(track, s), 0, 27), forward);
  });
});
