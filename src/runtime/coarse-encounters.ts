import { parseDurationSeconds } from "../kernel/duration.js";
import { drawUnitForKey } from "../kernel/stochastic.js";
import { DEFAULT_ENCOUNTERS, type EncounterKind, type SimfileEncounters } from "../schema/fidelity.js";
import type { CoarseLinkExitEvent, CoarseMovement } from "./coarse-movement.js";
import type { TransitState } from "./types.js";

export interface CoarseEncounterEmission {
  readonly kind: `encounter.${EncounterKind}`;
  readonly actors: readonly [string, string];
  readonly location: string;
  readonly locationKind: "place" | "link";
  readonly delayTicks?: number;
  readonly dwellTicks?: number;
}

interface Interval {
  readonly actor: string;
  readonly start: number;
  readonly end: number;
}

const pairKey = (a: string, b: string): string => `${a}\u0000${b}`;
const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const undirectedLinkKey = (linkKey: string): string => {
  const sep = linkKey.indexOf(">");
  if (sep < 0) return linkKey;
  const u = linkKey.slice(0, sep), v = linkKey.slice(sep + 1);
  return u <= v ? `${u}-${v}` : `${v}-${u}`;
};

const pickKind = (
  eligible: readonly EncounterKind[],
  draw: number,
  loadRatio: number
): EncounterKind => {
  if (eligible.length === 1) return eligible[0]!;
  const weights = eligible.map((kind) => (kind === "delayed" ? 1 + Math.min(3, loadRatio) : 1));
  const total = weights.reduce((sum, w) => sum + w, 0);
  let cursor = draw * total;
  for (let i = 0; i < eligible.length; i += 1) {
    cursor -= weights[i]!;
    if (cursor < 0) return eligible[i]!;
  }
  return eligible.at(-1)!;
};

/**
 * Deterministic co-presence encounter engine for `coarse` fidelity spans.
 * Tracks place and link overlap windows, evaluates named-named, named-cohort, and watched
 * actor pairs in sorted `(location, actorA, actorB)` order using seeded SHA-256 draws,
 * enforces per-pair cooldowns, and folds cohort-cohort crowding into corridor delayed counts.
 */
export class CoarseEncounters {
  readonly windowTicks: number;
  readonly cooldownTicks: number;
  private readonly placeRate: number;
  private readonly linkRate: number;
  private readonly placeKinds: readonly EncounterKind[];
  private readonly linkKinds: readonly EncounterKind[];
  private readonly seed: string;
  private readonly lastEncounter = new Map<string, number>();
  private readonly enteredPlaceAt = new Map<string, number>();
  private readonly windowPlaceExits = new Map<string, Interval[]>();
  private readonly windowPlaceEnters = new Map<string, { actor: string; tick: number }[]>();
  private readonly windowLinkExits = new Map<string, { corridor: string; load: number; capacity: number; intervals: Interval[] }>();
  private readonly corridorDelayed = new Map<string, number>();
  private windowStart = 0;

  constructor(
    seed: string,
    simPerTickSeconds: number,
    config: Partial<SimfileEncounters> | undefined,
    private readonly isWatchedActor: (actor: string) => boolean
  ) {
    this.seed = seed.trim();
    const windowSec = parseDurationSeconds(config?.window ?? DEFAULT_ENCOUNTERS.window);
    const cooldownSec = parseDurationSeconds(config?.cooldown ?? DEFAULT_ENCOUNTERS.cooldown);
    this.windowTicks = Math.max(1, Math.round(windowSec / Math.max(1e-6, simPerTickSeconds)));
    this.cooldownTicks = Math.max(0, Math.round(cooldownSec / Math.max(1e-6, simPerTickSeconds)));
    this.placeRate = config?.place_rate ?? DEFAULT_ENCOUNTERS.place_rate;
    this.linkRate = config?.link_rate ?? DEFAULT_ENCOUNTERS.link_rate;
    const kinds = config?.kinds ?? [...DEFAULT_ENCOUNTERS.kinds];
    this.linkKinds = kinds;
    this.placeKinds = kinds.filter((kind) => kind !== "delayed");
  }

  /** Aggregate cohort-cohort corridor delayed counts accumulated over coarse spans. */
  corridorDelayedCounts(): Record<string, number> {
    return Object.fromEntries([...this.corridorDelayed].sort(([a], [b]) => compareStr(a, b)));
  }

  /** Records when `actor` arrived at `place` so overlap duration within a window is exact. */
  onPlaceEnter(actor: string, place: string, tick: number): void {
    this.enteredPlaceAt.set(actor, tick);
    let list = this.windowPlaceEnters.get(place);
    if (!list) { list = []; this.windowPlaceEnters.set(place, list); }
    list.push({ actor, tick });
  }

  /** Records when `actor` left `place` mid-window so partial-window overlaps are captured. */
  onPlaceLeave(actor: string, place: string, tick: number): void {
    const start = Math.max(this.windowStart, this.enteredPlaceAt.get(actor) ?? this.windowStart);
    this.enteredPlaceAt.delete(actor);
    const end = Math.max(start + 1, tick);
    let list = this.windowPlaceExits.get(place);
    if (!list) { list = []; this.windowPlaceExits.set(place, list); }
    list.push({ actor, start, end });
  }

  /** Captures a completed link traversal from `CoarseMovement.onLinkExit`. */
  onLinkExit(event: CoarseLinkExitEvent): void {
    const start = Math.max(this.windowStart, event.enterTime);
    const end = event.exitTime;
    if (end <= start) return;
    const key = undirectedLinkKey(event.linkKey);
    let bucket = this.windowLinkExits.get(key);
    if (!bucket) {
      bucket = { corridor: event.corridor, load: event.load, capacity: event.capacity, intervals: [] };
      this.windowLinkExits.set(key, bucket);
    } else {
      bucket.load = Math.max(bucket.load, event.load);
    }
    bucket.intervals.push({ actor: event.actor, start, end });
  }

  /** Evaluates the completed window at `tick` (no-op on intermediate ticks within a window). */
  evaluateTick(
    tick: number,
    presence: Readonly<Record<string, string>>,
    coarseMovement: CoarseMovement | undefined,
    transit: Map<string, TransitState>
  ): CoarseEncounterEmission[] {
    if ((tick + 1) % this.windowTicks !== 0) return [];
    const windowIndex = Math.floor(tick / this.windowTicks);
    const wStart = windowIndex * this.windowTicks;
    const wEnd = wStart + this.windowTicks;
    const emissions: CoarseEncounterEmission[] = [];

    if (this.placeRate > 0 && this.placeKinds.length > 0) {
      this.evaluatePlaces(windowIndex, wStart, wEnd, tick, presence, emissions);
    }
    if (this.linkRate > 0 && this.linkKinds.length > 0) {
      this.evaluateLinks(windowIndex, wStart, wEnd, tick, coarseMovement, transit, emissions);
    }

    this.windowPlaceExits.clear();
    this.windowPlaceEnters.clear();
    this.windowLinkExits.clear();
    this.windowStart = wEnd;
    return emissions;
  }

  private evaluatePlaces(
    windowIndex: number, wStart: number, wEnd: number, tick: number,
    presence: Readonly<Record<string, string>>,
    emissions: CoarseEncounterEmission[]
  ): void {
    const byPlace = new Map<string, Interval[]>();
    const hasWatched = new Set<string>();

    for (const [actor, place] of Object.entries(presence)) {
      const start = Math.max(wStart, this.enteredPlaceAt.get(actor) ?? wStart);
      let list = byPlace.get(place);
      if (!list) { list = []; byPlace.set(place, list); }
      list.push({ actor, start, end: wEnd });
      if (this.isWatchedActor(actor)) hasWatched.add(place);
    }
    for (const [place, enters] of this.windowPlaceEnters) {
      let list = byPlace.get(place);
      if (!list) { list = []; byPlace.set(place, list); }
      for (const entry of enters) {
        const start = Math.max(wStart, entry.tick);
        if (wEnd > start) {
          list.push({ actor: entry.actor, start, end: wEnd });
          if (this.isWatchedActor(entry.actor)) hasWatched.add(place);
        }
      }
    }
    for (const [place, exits] of this.windowPlaceExits) {
      let list = byPlace.get(place);
      if (!list) { list = []; byPlace.set(place, list); }
      for (const iv of exits) {
        list.push(iv);
        if (this.isWatchedActor(iv.actor)) hasWatched.add(place);
      }
    }

    for (const place of [...hasWatched].sort(compareStr)) {
      const list = byPlace.get(place);
      if (!list) continue;
      this.evaluateLocationPairs(windowIndex, tick, place, "place", list, this.placeRate, 0, this.placeKinds, undefined, undefined, emissions);
    }
  }

  private evaluateLinks(
    windowIndex: number, wStart: number, wEnd: number, tick: number,
    coarseMovement: CoarseMovement | undefined,
    transit: Map<string, TransitState>,
    emissions: CoarseEncounterEmission[]
  ): void {
    const byLink = new Map<string, { corridor: string; load: number; capacity: number; intervals: Interval[] }>();

    for (const [linkKey, bucket] of this.windowLinkExits) {
      byLink.set(linkKey, { ...bucket, intervals: [...bucket.intervals] });
    }
    if (coarseMovement) {
      for (const active of coarseMovement.activeLinks()) {
        if (active.load > active.capacity) {
          const extra = Math.max(1, Math.floor(active.load - active.capacity));
          this.corridorDelayed.set(active.corridor, (this.corridorDelayed.get(active.corridor) ?? 0) + extra);
        }
        const key = undirectedLinkKey(active.linkKey);
        let bucket = byLink.get(key);
        if (!bucket) {
          bucket = { corridor: active.corridor, load: active.load, capacity: active.capacity, intervals: [] };
          byLink.set(key, bucket);
        } else {
          bucket.load = Math.max(bucket.load, active.load);
        }
        for (const actor of active.actors) {
          const st = coarseMovement.stateOf(actor);
          const start = Math.max(wStart, st?.enterTime ?? wStart);
          bucket.intervals.push({ actor, start, end: wEnd });
        }
      }
    }

    for (const linkKey of [...byLink.keys()].sort(compareStr)) {
      const bucket = byLink.get(linkKey)!;
      if (!bucket.intervals.some((iv) => this.isWatchedActor(iv.actor))) continue;
      const loadRatio = bucket.load / Math.max(1, bucket.capacity);
      const effectiveRate = this.linkKinds.includes("delayed")
        ? Math.min(1, this.linkRate * (1 + Math.min(2, loadRatio)))
        : this.linkRate;
      this.evaluateLocationPairs(windowIndex, tick, bucket.corridor, "link", bucket.intervals, effectiveRate, loadRatio, this.linkKinds, coarseMovement, transit, emissions);
    }
  }

  private evaluateLocationPairs(
    windowIndex: number, tick: number, location: string, locationKind: "place" | "link",
    rawIntervals: readonly Interval[], rate: number, loadRatio: number,
    kinds: readonly EncounterKind[],
    coarseMovement: CoarseMovement | undefined, transit: Map<string, TransitState> | undefined,
    emissions: CoarseEncounterEmission[]
  ): void {
    // Merge multiple intervals per actor within this location/window to their bounding span.
    const merged = new Map<string, { start: number; end: number }>();
    for (const iv of rawIntervals) {
      const prev = merged.get(iv.actor);
      if (!prev) merged.set(iv.actor, { start: iv.start, end: iv.end });
      else { prev.start = Math.min(prev.start, iv.start); prev.end = Math.max(prev.end, iv.end); }
    }
    const actors = [...merged.keys()].sort(compareStr);
    if (actors.length < 2) return;

    const watchedFlags = actors.map((actor) => this.isWatchedActor(actor));
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i]!;
      const aWatched = watchedFlags[i]!;
      const ivA = merged.get(a)!;
      for (let j = i + 1; j < actors.length; j += 1) {
        if (!aWatched && !watchedFlags[j]!) continue;
        const b = actors[j]!;
        const ivB = merged.get(b)!;
        const overlap = Math.min(ivA.end, ivB.end) - Math.max(ivA.start, ivB.start);
        if (overlap <= 0) continue;

        const key = pairKey(a, b);
        const last = this.lastEncounter.get(key);
        if (last !== undefined && tick - last < this.cooldownTicks) continue;

        const d = Math.min(this.windowTicks, overlap);
        const prob = 1 - Math.pow(1 - rate, d / this.windowTicks);
        const draw = drawUnitForKey(`${this.seed}:encounter:${windowIndex}:${a}:${b}:${location}`);
        if (draw >= prob) continue;

        const kindDraw = drawUnitForKey(`${this.seed}:encounter-kind:${windowIndex}:${a}:${b}:${location}`);
        const kind = pickKind(kinds, kindDraw, loadRatio);
        this.lastEncounter.set(key, tick);

        let delayTicks: number | undefined;
        let dwellTicks: number | undefined;
        if (kind === "delayed" && locationKind === "link") {
          delayTicks = Math.max(1, Math.min(3, Math.ceil(this.windowTicks / 2)));
          if (coarseMovement && transit) {
            coarseMovement.applyDelay(a, delayTicks, tick, transit);
            coarseMovement.applyDelay(b, delayTicks, tick, transit);
          }
        } else if (kind === "talked") {
          dwellTicks = 1;
          if (locationKind === "link" && coarseMovement && transit) {
            coarseMovement.applyDelay(a, dwellTicks, tick, transit);
            coarseMovement.applyDelay(b, dwellTicks, tick, transit);
          }
        }
        emissions.push({
          kind: `encounter.${kind}`,
          actors: [a, b],
          location,
          locationKind,
          ...(delayTicks !== undefined && { delayTicks }),
          ...(dwellTicks !== undefined && { dwellTicks })
        });
      }
    }
  }
}
