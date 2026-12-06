import type { TransitSample, TransitState } from "./types.js";

/** Who is at each place, by id order. Cohort members at rest hold no presence, so they are counted apart. */
export const occupancyFor = (
  placeIds: readonly string[],
  presence: Readonly<Record<string, string>>
): Record<string, string[]> => {
  const occupancy: Record<string, string[]> = Object.fromEntries(
    placeIds.map((placeId) => [placeId, []])
  );
  for (const [agentId, placeId] of Object.entries(presence).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
    (occupancy[placeId] ??= []).push(agentId);
  }
  return occupancy;
};

export const transitFor = (
  tick: number,
  transit: ReadonlyMap<string, TransitState>
): TransitSample[] => [...transit.values()]
  .sort((left, right) => left.agent < right.agent ? -1 : left.agent > right.agent ? 1 : 0)
  .map(({ arrivalTick, ...travel }) => ({ ...travel, ticksRemaining: arrivalTick - tick }));
