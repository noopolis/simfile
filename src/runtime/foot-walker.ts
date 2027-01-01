import { parseMemberId } from "../schema/cohorts.js";
import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootGate, type FootLane } from "./foot-lanes.js";
import type { FootSpace } from "./foot-space.js";
import type { Retreat } from "./foot-jams.js";
import type { GuidedTrip } from "./navigation-trip.js";

export const footSlices = 48;

export interface CohortFootCensus {
  full: number;
  coarse: number;
  spacingChecks: number;
}

/** Tracks full/coarse walker-ticks and spacing checks overall and per cohort. */
export class FootCensusTracker {
  readonly census = { full: 0, coarse: 0, replayed: 0 };
  spacingChecks = 0;
  readonly byCohort = new Map<string, CohortFootCensus>();

  private readonly byActor = new Map<string, CohortFootCensus | null>();

  private bucket(actor: string): CohortFootCensus | undefined {
    const cached = this.byActor.get(actor);
    if (cached !== undefined) return cached ?? undefined;
    const cohort = parseMemberId(actor)?.cohort;
    if (!cohort) { this.byActor.set(actor, null); return undefined; }
    let entry = this.byCohort.get(cohort);
    if (!entry) {
      entry = { full: 0, coarse: 0, spacingChecks: 0 };
      this.byCohort.set(cohort, entry);
    }
    this.byActor.set(actor, entry);
    return entry;
  }

  recordTick(actor: string, coarse: boolean): void {
    this.census[coarse ? "coarse" : "full"] += 1;
    const entry = this.bucket(actor);
    if (entry) entry[coarse ? "coarse" : "full"] += 1;
  }

  recordCheck(actor: string): void {
    this.spacingChecks += 1;
    const entry = this.bucket(actor);
    if (entry) entry.spacingChecks += 1;
  }
}

export interface FootKnot {
  time: number;
  step: number;
  at?: BodyPose;
}
export interface FootAccount {
  actor: string;
  born: number;
  hold: boolean;
  diameter: number;
  yieldPriority?: number;
  side: number;
  crowded?: boolean;
  yieldsTo?: object;
  clearFor?: FootAccount;
  waitsFor?: FootAccount;
  resting?: boolean;
  here?: BodyPose;
  at?: BodyPose;
  held: FootGate[];
  course(): { trip: GuidedTrip; lane: FootLane };
  plan?: FootKnot[];
  stuck?: number;
  retreat?: Retreat;
}
export interface Walker {
  token: FootAccount;
  trip: GuidedTrip;
  lane: FootLane;
  step: number;
  at?: BodyPose;
  done: boolean;
  knots: FootKnot[];
  retry?: { other: FootAccount; pose: BodyPose; after: number };
  // Nobody can reach this walker during the tick, so it follows its route without collision work.
  coarse?: boolean;
  // The padded region the walker could reach this tick, and what a replay of its tick starts from.
  interest?: number[];
  start?: Pick<FootAccount, "diameter" | "here">;
  revealed?: boolean;
}
export interface Slice {
  space: FootSpace;
  ahead?: FootSpace;
  canStand?: (at: BodyPose, diameter: number) => boolean;
  gates: Map<string, number | FootAccount>;
}

export function pose(walker: Walker, step: number, side = walker.token.side): BodyPose {
  return footPosition(walker.lane.side(side), step / walker.trip.totalSteps);
}
