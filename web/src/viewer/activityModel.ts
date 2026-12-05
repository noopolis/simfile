import type { TimelineEvent } from "../store/timeline.js";
import { recordedTickOf } from "./variableModel.js";

/** One recorded happening placed on the world clock. */
export interface ActivityItem {
  /** Set for records an agent decided (agentic provenance or an agent authority). */
  readonly agentic: boolean;
  readonly tick: number;
}

export interface ActivityBucket {
  readonly agentic: number;
  /** First and last tick the bar covers, inclusive. */
  readonly fromTick: number;
  readonly toTick: number;
  readonly total: number;
}

/** Clock ticks and spatial samples mark time; they are not activity. */
const isMarker = (type: string): boolean => type === "clock.sync" || type === "spatial.sample";

/**
 * One bar per tick, or per run of ticks when the record is longer than
 * `maxBars`. Empty ticks keep their bar so the strip reads as a time axis.
 */
export const activityBuckets = (
  items: readonly ActivityItem[],
  firstTick: number,
  lastTick: number,
  maxBars = 120,
): ActivityBucket[] => {
  if (!(lastTick >= firstTick)) return [];
  const span = lastTick - firstTick + 1;
  const width = Math.max(1, Math.ceil(span / maxBars));
  const count = Math.ceil(span / width);
  const totals = new Array<number>(count).fill(0);
  const agentic = new Array<number>(count).fill(0);
  for (const item of items) {
    if (item.tick < firstTick || item.tick > lastTick) continue;
    const index = Math.floor((item.tick - firstTick) / width);
    totals[index]! += 1;
    if (item.agentic) agentic[index]! += 1;
  }
  return totals.map((total, index) => ({
    agentic: agentic[index]!,
    fromTick: firstTick + index * width,
    toTick: Math.min(lastTick, firstTick + (index + 1) * width - 1),
    total,
  }));
};

export const bucketIndexAt = (buckets: readonly ActivityBucket[], tick: number | undefined): number => {
  if (tick === undefined || buckets.length === 0) return -1;
  const index = buckets.findIndex((bucket) => tick >= bucket.fromTick && tick <= bucket.toTick + 0.999);
  return index >= 0 ? index : tick < buckets[0]!.fromTick ? 0 : buckets.length - 1;
};

/** The world tick each run event happened in: its own stated tick, else the latest clock before it. */
export const timelineEventTicks = (events: readonly TimelineEvent[]): number[] => {
  let current = 0;
  return events.map((event) => {
    const stated = recordedTickOf(event);
    if (event.type === "clock.sync" && stated !== undefined) current = stated;
    return stated ?? current;
  });
};

const agentAuthorities = new Set(["daimon", "moltnet", "mneme"]);

export const timelineActivity = (events: readonly TimelineEvent[]): ActivityItem[] => {
  const ticks = timelineEventTicks(events);
  return events.flatMap((event, index) => isMarker(event.type) ? [] : [{
    agentic: agentAuthorities.has(event.authority) || event.type.startsWith("dynamics.action"),
    tick: ticks[index]!,
  }]);
};

export interface CauseLink {
  readonly actor?: string;
  readonly id: string;
  readonly text?: string;
  readonly type: string;
}

/**
 * The recorded cause chain of an event: its first named cause, that cause's
 * first cause, and so on. Only real event ids are followed; a cause the
 * record does not contain ends the chain.
 */
export const causeChain = <T extends { readonly causes?: readonly string[] }>(
  startId: string,
  byId: ReadonlyMap<string, T>,
  describe: (event: T, id: string) => CauseLink,
  depth = 4,
): CauseLink[] => {
  const chain: CauseLink[] = [];
  const seen = new Set<string>([startId]);
  const start = byId.get(startId);
  let current: T | undefined = start;
  while (current && chain.length < depth) {
    const next: string | undefined = current.causes?.find((id) => byId.has(id) && !seen.has(id));
    if (next === undefined) break;
    seen.add(next);
    current = byId.get(next);
    if (current) chain.push(describe(current, next));
  }
  return chain;
};

/** The latest event at or before `cursor` that is activity rather than a clock mark. */
export const latestActivityIndex = (types: readonly string[], cursor: number): number => {
  for (let index = Math.min(cursor, types.length - 1); index >= 0; index -= 1) {
    if (!isMarker(types[index]!)) return index;
  }
  return -1;
};
