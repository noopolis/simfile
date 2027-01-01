// The shapes travelling groups share: the world they travel in, their hops and their journeys.

import type { Simfile } from "../schema/model.js";
import type { CohortMembers } from "./cohort-members.js";
import type { ActorAgenda } from "./goal-agenda.js";
import type { CompiledGoalSeeker, HabitStore } from "./goal-seeker.js";
import type { GoInput, GoRefusal } from "./goal-types.js";
import type { FlowLeg, FlowRides } from "./group-flow-rides.js";
import type { GroupFlows } from "./group-flows.js";
import type { RoutePlanner } from "./route-planner.js";
import type { TravelOptions } from "./trace-compile.js";

/** A service body as riders see it. */
export interface CrowdRun {
  readonly id: string;
  readonly line: string;
  readonly index: number;
  readonly moving: boolean;
  readonly closed?: boolean;
  readonly passengers: Set<string>;
}

/** Riders who travel as counts: they alight from and board standing bodies just before bodies leave. */
export interface ServiceCrowd {
  exchange(runs: Iterable<CrowdRun>, free: (run: CrowdRun) => number, tick: number): void;
}

export interface JourneyWorld {
  simfile: Simfile;
  members: CohortMembers;
  travelOptions: TravelOptions;
  planners: ReadonlyMap<string, RoutePlanner>;
  seed: string;
  secondsPerTick: number;
  flows: GroupFlows;
  spacing: number;
  /** The links a walk between two places takes, and its length. */
  walkRoute(from: string, to: string, local?: boolean): { route: readonly number[]; metres: number } | undefined;
  /** Trips on profiles that ride in flow groups, and the flows each profile rides. */
  rides?: FlowRides;
  rideFlows?: ReadonlyMap<string, GroupFlows>;
}

export interface Ride { line: string; board: number; alight: number; exit: number }
export type Hop =
  | { kind: "walk"; to: string; through?: string[]; legs?: FlowLeg[] }
  | { kind: "timed"; to: string; until: number; through?: string[] }
  | { kind: "access" | "wait"; to: string; from: string; route: string; ride: Ride; until: number }
  | { kind: "ride"; to: string; ride: Ride; run: string }
  | { kind: "exit"; to: string; until: number };

/** Each journey belongs to one cohort. A member's index is enough until a public event needs its id. */
export interface Roster {
  cohort: string;
  own: Journey[];
  away: Map<number, Journey>;
}

export interface Journey {
  id: string;
  leader: string;
  roster: Roster;
  members: number[];
  policy: CompiledGoalSeeker;
  planner?: RoutePlanner;
  agenda: ActorAgenda;
  store: HabitStore;
  place?: string;
  /** The tick it next decides at, while it stands at a place. */
  due: number;
  hop?: Hop;
  refused?: { input: GoInput; code: GoRefusal }[];
  splits: number;
  /** A shared trip out: its members are also in their own group, which counts them only while they are home. */
  outing: boolean;
  /** Where an outing starts and ends; away from it, its members count with it and not with their own group. */
  home?: string;
  /** Index in `journeys`, which a launched walk reports when it arrives. */
  index: number;
  /** The flow-group profile its members ride, and where their vehicles stand when not with them. */
  ride?: string;
  parked?: string;
  /** The main mode of the trip under way, until it reaches a place that is not a service stop. */
  trip?: string;
}
