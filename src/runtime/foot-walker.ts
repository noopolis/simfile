import type { BodyPose } from "../schema/movement.js";
import { footPosition, type FootGate, type FootLane } from "./foot-lanes.js";
import type { FootSpace } from "./foot-space.js";
import type { Retreat } from "./foot-jams.js";
import type { GuidedTrip } from "./navigation-trip.js";

export const footSlices = 48;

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
