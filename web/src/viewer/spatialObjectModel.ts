import type { ViewerSpatialObjectSample, ViewerSpatialSample } from "./types.js";

const presentationTickDurationMs = 20;

export const spatialSampleAtTick = (
  samples: readonly ViewerSpatialSample[],
  tick: number,
): ViewerSpatialSample | undefined =>
  samples.filter((sample) => sample.tick <= tick).at(-1);

export const spatialObjectAtTick = (
  samples: readonly ViewerSpatialSample[],
  tick: number,
  id: string,
): ViewerSpatialObjectSample | undefined =>
  spatialSampleAtTick(samples, tick)?.objects?.find((object) => object.id === id);

const clampTangent = (value: number, displacement: number): number => {
  if (displacement === 0 || value * displacement <= 0) return 0;
  const bound = Math.abs(displacement) * 3;
  return Math.sign(displacement) * Math.min(bound, Math.abs(value));
};

const interpolateAxis = (
  from: number,
  to: number,
  fromVelocity: number,
  toVelocity: number,
  ratio: number,
  durationSeconds: number,
): number => {
  const ratio2 = ratio * ratio;
  const ratio3 = ratio2 * ratio;
  const displacement = to - from;
  const fromTangent = clampTangent(fromVelocity * durationSeconds, displacement);
  const toTangent = clampTangent(toVelocity * durationSeconds, displacement);
  return (2 * ratio3 - 3 * ratio2 + 1) * from
    + (ratio3 - 2 * ratio2 + ratio) * fromTangent
    + (-2 * ratio3 + 3 * ratio2) * to
    + (ratio3 - ratio2) * toTangent;
};

const interpolatedVelocity = (
  from: number,
  to: number,
  fromVelocity: number,
  toVelocity: number,
  ratio: number,
  durationSeconds: number,
): number => {
  const displacement = to - from;
  const fromTangent = clampTangent(fromVelocity * durationSeconds, displacement);
  const toTangent = clampTangent(toVelocity * durationSeconds, displacement);
  const ratio2 = ratio * ratio;
  return ((6 * ratio2 - 6 * ratio) * from
    + (3 * ratio2 - 4 * ratio + 1) * fromTangent
    + (-6 * ratio2 + 6 * ratio) * to
    + (3 * ratio2 - 2 * ratio) * toTangent) / durationSeconds;
};

const isImplicitDiscontinuity = (
  prior: ViewerSpatialObjectSample,
  next: ViewerSpatialObjectSample,
  durationTicks: number,
  tickDurationMs: number,
): boolean => {
  if (durationTicks <= 0 || tickDurationMs <= 0) return true;
  const displacement = Math.hypot(
    next.position[0] - prior.position[0],
    next.position[1] - prior.position[1],
  );
  const endpointSpeedPerSecond = Math.max(
    Math.hypot(...(prior.velocity ?? [0, 0])),
    Math.hypot(...(next.velocity ?? [0, 0])),
  );
  const ticksPerSecond = 1_000 / tickDurationMs;
  const sampledSpeedPerSecond = displacement / durationTicks * ticksPerSecond;
  return sampledSpeedPerSecond > Math.max(12, endpointSpeedPerSecond * 4 + 2);
};

/** Index of the newest sample at or before `tick`, by binary search over tick order. */
export const priorSampleIndex = (
  samples: readonly ViewerSpatialSample[],
  tick: number,
): number => {
  let low = 0;
  let high = samples.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (samples[middle]!.tick <= tick) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
};

/**
 * Presentation-only position of one object between two authoritative samples.
 * Discontinuities hold the prior value and cut exactly at the next sample.
 */
export const interpolateSpatialObject = (
  prior: ViewerSpatialSample,
  priorObject: ViewerSpatialObjectSample,
  next: ViewerSpatialSample | undefined,
  nextObject: ViewerSpatialObjectSample | undefined,
  tick: number,
  tickDurationMs: number,
): ViewerSpatialObjectSample => {
  if (prior.tick === tick || next === undefined || nextObject === undefined) return priorObject;
  if (next.discontinuities?.includes(priorObject.id)) return priorObject;
  const tickSpan = next.tick - prior.tick;
  if (tickSpan <= 0) return priorObject;
  if (isImplicitDiscontinuity(priorObject, nextObject, tickSpan, tickDurationMs)) {
    return priorObject;
  }
  const ratio = Math.max(0, Math.min(1, (tick - prior.tick) / tickSpan));
  if (ratio >= 1) return nextObject;
  const fromVelocity = priorObject.velocity ?? [0, 0];
  const toVelocity = nextObject.velocity ?? [0, 0];
  const durationSeconds = tickSpan * tickDurationMs / 1_000;
  const axis = (index: 0 | 1) => [
    interpolateAxis(
      priorObject.position[index], nextObject.position[index],
      fromVelocity[index], toVelocity[index], ratio, durationSeconds,
    ),
    interpolatedVelocity(
      priorObject.position[index], nextObject.position[index],
      fromVelocity[index], toVelocity[index], ratio, durationSeconds,
    ),
  ] as const;
  const [x, vx] = axis(0);
  const [y, vy] = axis(1);
  return { id: priorObject.id, position: [x, y], velocity: [vx, vy] };
};

/**
 * Returns a presentation-only position between authoritative samples.
 * Discontinuities hold the prior value and cut exactly at the next sample.
 */
export const spatialObjectAtPresentationTick = (
  samples: readonly ViewerSpatialSample[],
  tick: number,
  id: string,
  tickDurationMs = presentationTickDurationMs,
): ViewerSpatialObjectSample | undefined => {
  const priorIndex = priorSampleIndex(samples, tick);
  if (priorIndex < 0) return undefined;
  const prior = samples[priorIndex]!;
  const priorObject = prior.objects?.find((object) => object.id === id);
  if (priorObject === undefined) return undefined;
  const next = samples[priorIndex + 1];
  const nextObject = next?.objects?.find((object) => object.id === id);
  return interpolateSpatialObject(prior, priorObject, next, nextObject, tick, tickDurationMs);
};

/** Every object present at `tick`, interpolated for presentation, in one pass over the sample. */
export const spatialObjectsAtPresentationTick = (
  samples: readonly ViewerSpatialSample[],
  tick: number,
  tickDurationMs = presentationTickDurationMs,
): ViewerSpatialObjectSample[] => {
  const priorIndex = priorSampleIndex(samples, tick);
  if (priorIndex < 0) return [];
  const prior = samples[priorIndex]!;
  const next = samples[priorIndex + 1];
  const nextById = new Map((next?.objects ?? []).map((object) => [object.id, object]));
  return (prior.objects ?? []).map((object) =>
    interpolateSpatialObject(prior, object, next, nextById.get(object.id), tick, tickDurationMs));
};
