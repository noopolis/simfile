import type { Point } from "./geometry.js";

/**
 * A line's track as one polyline with its arc length, closed when the line
 * comes back to where it started. Vehicles are placed on it by distance, so
 * every section of an articulated vehicle has both ends on the rails and
 * turns with them.
 */
export interface TrackPath {
  readonly closed: boolean;
  /** Arc length at each point. */
  readonly distances: readonly number[];
  readonly length: number;
  readonly points: readonly Point[];
}

/** One section of a vehicle, rear to front, both ends on the track. */
export interface TrackSection {
  readonly front: Point;
  readonly rear: Point;
}

const same = (a: Point, b: Point): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

/** Joins a line's legs, in stop order, into one track path. */
export const trackPath = (legs: ReadonlyArray<readonly Point[]>): TrackPath => {
  const points: Point[] = [];
  for (const leg of legs) {
    for (const point of leg) {
      if (points.length === 0 || !same(points.at(-1)!, point)) points.push(point);
    }
  }
  const closed = points.length > 2 && same(points[0]!, points.at(-1)!);
  const distances = [0];
  for (let i = 1; i < points.length; i += 1) {
    distances.push(distances[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  }
  return { closed, distances, length: distances.at(-1) ?? 0, points };
};

const wrap = (track: TrackPath, s: number): number => {
  if (!track.closed || track.length === 0) return Math.max(0, Math.min(track.length, s));
  const r = s % track.length;
  return r < 0 ? r + track.length : r;
};

const segmentAt = (track: TrackPath, s: number): number => {
  let lo = 0;
  let hi = track.points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track.distances[mid]! <= s) lo = mid;
    else hi = mid;
  }
  return lo;
};

/** The point at arc length `s`, wrapping round a closed track and clamped on an open one. */
export const pointOnTrack = (track: TrackPath, s: number): Point => {
  if (track.points.length === 0) return [0, 0];
  if (track.points.length === 1) return track.points[0]!;
  const at = wrap(track, s);
  const i = segmentAt(track, at);
  const a = track.points[i]!;
  const b = track.points[i + 1]!;
  const span = track.distances[i + 1]! - track.distances[i]!;
  const k = span > 0 ? (at - track.distances[i]!) / span : 0;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
};

/** The direction of travel at arc length `s`, in radians (x right, y down). */
export const trackDirection = (track: TrackPath, s: number): number => {
  if (track.points.length < 2) return 0;
  const i = segmentAt(track, wrap(track, s));
  const a = track.points[i]!;
  const b = track.points[i + 1]!;
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
};

/** The arc length of the track point nearest `p`, and how far `p` is from it. */
export const projectOnTrack = (track: TrackPath, p: Point): { distance: number; s: number } => {
  let best = { distance: Infinity, s: 0 };
  for (let i = 1; i < track.points.length; i += 1) {
    const a = track.points[i - 1]!;
    const b = track.points[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const span = dx * dx + dy * dy;
    const t = span > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / span)) : 0;
    const d = Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
    if (d < best.distance) best = { distance: d, s: track.distances[i - 1]! + Math.sqrt(span) * t };
  }
  return best;
};

/** A vehicle `length` long has this many articulated sections, about nine metres each. */
export const sectionCount = (length: number): number => Math.max(1, Math.min(5, Math.round(length / 9)));

/**
 * The sections of a vehicle whose centre is at arc length `s`. `forward` is
 * +1 when it faces the direction the track runs, -1 when it faces back. Each
 * section's rear and front lie on the track, a `gap` apart along it, so the
 * vehicle bends at its joints exactly as the rails do.
 */
export const sectionsOnTrack = (
  track: TrackPath,
  s: number,
  length: number,
  sections = sectionCount(length),
  gap = 0.6,
  forward: 1 | -1 = 1,
): TrackSection[] => {
  const piece = (length - gap * (sections - 1)) / sections;
  const out: TrackSection[] = [];
  for (let i = 0; i < sections; i += 1) {
    const rearAt = s - length / 2 + i * (piece + gap);
    const frontAt = rearAt + piece;
    out.push({ front: pointOnTrack(track, s + (frontAt - s) * forward), rear: pointOnTrack(track, s + (rearAt - s) * forward) });
  }
  return out;
};

/** How a section points, rear to front, in radians. */
export const sectionHeading = (section: TrackSection): number =>
  Math.atan2(section.front[1] - section.rear[1], section.front[0] - section.rear[0]);

/**
 * Where a vehicle reported at `at`, facing `heading`, stands on the track:
 * its arc length and which way it faces. `undefined` when it is off the track,
 * so the caller draws it as a rigid body instead.
 */
export const placeOnTrack = (track: TrackPath, at: Point, heading: number, tolerance = 1.5): { forward: 1 | -1; s: number } | undefined => {
  if (track.points.length < 2) return undefined;
  const found = projectOnTrack(track, at);
  if (found.distance > tolerance) return undefined;
  const along = trackDirection(track, found.s);
  return { forward: Math.cos(heading - along) >= 0 ? 1 : -1, s: found.s };
};

/** The sections of a vehicle reported at `at` facing `heading`, or `undefined` when it is off this track. */
export const vehicleSections = (track: TrackPath, at: Point, heading: number, length: number): TrackSection[] | undefined => {
  const placed = placeOnTrack(track, at, heading);
  return placed && sectionsOnTrack(track, placed.s, length, sectionCount(length), 0.6, placed.forward);
};
