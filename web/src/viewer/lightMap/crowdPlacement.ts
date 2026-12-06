import { restSpots } from "../../../../src/plan-map/floorplan.js";
import { hashNumbers, seededRandom } from "../../../../src/plan-map/geometry.js";
import type { MapPlace } from "../../../../src/plan-map/layout.js";
import type { WalkerState } from "../../../../src/plan-map/marks.js";
import { framePoint } from "../../../../src/plan-map/places.js";
import { toWorld, type LightBounds, type LightCamera, type LightViewport } from "./lightCamera.js";
import type { LightPlace } from "./lightScene.js";

/** Draw-only crowd counts from one recorded spatial sample. */
export interface ViewerCrowdSnapshot {
  readonly at: Readonly<Record<string, number>>;
  readonly travelling: number;
}

/** A street segment in y-up world metres, for placing unrecorded travelling crowd dots. */
export interface CrowdSegment {
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
}

export interface VisibleCrowdInput {
  readonly bounds: LightBounds;
  readonly crowd: ViewerCrowdSnapshot;
  /** Optional street segments (y-up world metres) for unrecorded travelling crowd members. */
  readonly links?: readonly CrowdSegment[];
  /** Upper bound on drawn dots per visible place so dense crowds stay fast to draw. */
  readonly maxPerPlace?: number;
  /** Upper bound on drawn dots across the whole viewport. */
  readonly maxTotal?: number;
  readonly places: readonly LightPlace[];
  /** Optional plan-map floor plans, keyed by place id, so resting dots stay inside the resting room. */
  readonly planPlaces?: ReadonlyMap<string, MapPlace>;
  /** Moving actors already drawn from recorded transit, subtracted from `crowd.travelling`. */
  readonly recordedMoving?: number;
  readonly seed: string;
  readonly tick: number;
}

export interface VisibleCrowdPlacement {
  readonly count: number;
  readonly states: readonly WalkerState[];
  /** Interleaved `[x0, y0, x1, y1, ...]` in y-up world metres, for drawing only. */
  readonly xy: Float64Array;
}

const DEFAULT_MAX_PER_PLACE = 240;
const DEFAULT_MAX_TOTAL = 4000;
const TRAVEL_CYCLE_TICKS = 24;

const stringHash = (text: string): number => hashNumbers([...text].map((ch) => ch.codePointAt(0)!));

const toWorldPlan = (point: readonly [number, number]): [number, number] => [point[0], -point[1]];

const placeIntersects = (place: LightPlace, bounds: LightBounds): boolean => {
  const reach = Math.hypot(place.halfW, place.halfH);
  return place.x + reach >= bounds.minX && place.x - reach <= bounds.maxX
    && place.y + reach >= bounds.minY && place.y - reach <= bounds.maxY;
};

const segmentIntersects = (segment: CrowdSegment, bounds: LightBounds): boolean => {
  const minX = Math.min(segment.a[0], segment.b[0]);
  const maxX = Math.max(segment.a[0], segment.b[0]);
  const minY = Math.min(segment.a[1], segment.b[1]);
  const maxY = Math.max(segment.a[1], segment.b[1]);
  return maxX >= bounds.minX && minX <= bounds.maxX && maxY >= bounds.minY && minY <= bounds.maxY;
};

/** The visible world rectangle (y-up metres) covered by `camera` and `viewport`. */
export const visibleWorldBounds = (camera: LightCamera, viewport: LightViewport): LightBounds => {
  const [minX, maxY] = toWorld(camera, 0, 0);
  const [maxX, minY] = toWorld(camera, viewport.width, viewport.height);
  return {
    maxX: Math.max(minX, maxX),
    maxY: Math.max(minY, maxY),
    minX: Math.min(minX, maxX),
    minY: Math.min(minY, maxY),
  };
};

/**
 * Places crowd members currently inside the viewer camera bounds on demand from the run seed,
 * for drawing only. Reads only immutable trace counts and layout geometry; never writes or
 * reaches any simulation state or ledger.
 */
export const placeVisibleCrowd = (input: VisibleCrowdInput): VisibleCrowdPlacement => {
  const maxPerPlace = input.maxPerPlace ?? DEFAULT_MAX_PER_PLACE;
  const maxTotal = input.maxTotal ?? DEFAULT_MAX_TOTAL;
  const seedHash = stringHash(input.seed || "simfile");
  const coords: number[] = [];
  const states: WalkerState[] = [];

  for (const place of input.places) {
    if (states.length >= maxTotal) break;
    const rawCount = input.crowd.at[place.id] ?? 0;
    if (rawCount <= 0 || !placeIntersects(place, input.bounds)) continue;
    const count = Math.min(rawCount, maxPerPlace, maxTotal - states.length);
    const planned = input.planPlaces?.get(place.id);
    const rand = seededRandom(hashNumbers([seedHash, stringHash(place.id), 1]));
    if (planned) {
      const spots = restSpots(planned.plan, count, 0.9);
      for (let i = 0; i < count; i += 1) {
        const base = spots[i]!;
        const jx = (rand() - 0.5) * 0.45;
        const jy = (rand() - 0.5) * 0.45;
        const [wx, wy] = toWorldPlan(framePoint(planned.frame, [base[0] + jx, base[1] + jy]));
        coords.push(wx, wy);
        states.push("home");
      }
    } else {
      const cos = Math.cos(place.angle ?? 0);
      const sin = Math.sin(place.angle ?? 0);
      for (let i = 0; i < count; i += 1) {
        const dx = (rand() - 0.5) * place.halfW * 1.5;
        const dy = (rand() - 0.5) * place.halfH * 1.5;
        coords.push(place.x + dx * cos - dy * sin, place.y + dx * sin + dy * cos);
        states.push("home");
      }
    }
  }

  const unrecorded = Math.max(0, input.crowd.travelling - (input.recordedMoving ?? 0));
  const links = input.links ?? [];
  if (unrecorded > 0 && links.length > 0 && states.length < maxTotal) {
    let totalLength = 0;
    const visible: Array<{ index: number; length: number; segment: CrowdSegment }> = [];
    for (let index = 0; index < links.length; index += 1) {
      const segment = links[index]!;
      const length = Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);
      if (length <= 1e-6) continue;
      totalLength += length;
      if (segmentIntersects(segment, input.bounds)) visible.push({ index, length, segment });
    }
    if (totalLength > 0 && visible.length > 0) {
      const visibleLength = visible.reduce((sum, entry) => sum + entry.length, 0);
      const target = Math.min(Math.round(unrecorded * (visibleLength / totalLength)), maxTotal - states.length);
      for (const entry of visible) {
        if (states.length >= maxTotal) break;
        const share = Math.min(Math.round(target * (entry.length / visibleLength)), maxTotal - states.length);
        if (share <= 0) continue;
        const rand = seededRandom(hashNumbers([seedHash, entry.index, 2]));
        const nx = -(entry.segment.b[1] - entry.segment.a[1]) / entry.length;
        const ny = (entry.segment.b[0] - entry.segment.a[0]) / entry.length;
        for (let i = 0; i < share; i += 1) {
          const phase = rand();
          const dir = rand() < 0.5 ? 1 : -1;
          const lateral = (rand() - 0.5) * 1.4;
          const frac = ((phase + dir * (input.tick / TRAVEL_CYCLE_TICKS)) % 1 + 1) % 1;
          const wx = entry.segment.a[0] + (entry.segment.b[0] - entry.segment.a[0]) * frac + nx * lateral;
          const wy = entry.segment.a[1] + (entry.segment.b[1] - entry.segment.a[1]) * frac + ny * lateral;
          if (wx < input.bounds.minX || wx > input.bounds.maxX || wy < input.bounds.minY || wy > input.bounds.maxY) continue;
          coords.push(wx, wy);
          states.push("moving");
        }
      }
    }
  }

  return { count: states.length, states, xy: Float64Array.from(coords) };
};
