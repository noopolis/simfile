// The behavior contract every actor with goals shares: what it senses, what it is
// told has changed, and what it can do. Mechanical policies and external agents get
// exactly these values; only who reads them differs.

import type { ThroughEntry } from "../schema/goals.js";
import type { PlannerObservation } from "./route-planner.js";

export const SECONDS_PER_DAY = 86_400;

/** Simulated time as a policy reads it: the tick, seconds since the run began, and the day. */
export interface GoalNow {
  tick: number;
  sim_time: number;
  day: number;
}

export type GoalState = "upcoming" | "open" | "met" | "late" | "missed";

/** One goal instance on one day, as `sense:agenda` shows it. Times are simulated seconds. */
export interface AgendaEntry {
  goal: number;
  day: number;
  at: string;
  /** When it opens; absent while it waits for the day's previous goal to end. */
  opens?: number;
  /** Its deadline: the first `by` at or after the opening. */
  by?: number;
  early?: number;
  late: number;
  give_up: number;
  /** The actor's own rule of thumb for the trip, when authored: about how long, and how far off it may be. */
  takes?: { about: number; error: number };
  /** Waypoints, in order: a place, or `{at, detour}` passed unless it costs more than `detour`. */
  through?: ThroughEntry[];
  state: GoalState;
}

export interface AgendaObservation {
  goals: AgendaEntry[];
  /** An agent's notices after the cursor it read from (all it keeps, without one). */
  notices?: Notice[];
  /** The last notice's number: pass it as `since` to read only newer ones. */
  cursor?: number;
  /** Notices past the read cursor that overflowed the agent's notice log and are gone. */
  lost?: number;
}

/** `sense:here`: the place the actor is at, or the trip it is on and what holds it. */
export type HereObservation =
  | { place: string }
  | { travelling: { from: string; to: string; progress?: number; hold?: string; passed?: string[] } };

export interface ActorObservations {
  "sense:agenda"?: AgendaObservation;
  "sense:here"?: HereObservation;
  /** A wired route planner's latest snapshot. */
  [instrument: `sense:instrument/${string}`]: PlannerObservation | undefined;
}

/** A change in a granted sense. The kinds are closed and versioned. */
export const NOTICE_KINDS = [
  "goal.added", "goal.opened", "goal.met", "goal.late", "goal.missed",
  "here.left", "here.arrived", "here.held", "here.moving", "here.passed", "instrument.published"
] as const;
export type NoticeKind = typeof NOTICE_KINDS[number];

export interface Notice {
  kind: NoticeKind;
  sense: "sense:agenda" | "sense:here" | `sense:instrument/${string}`;
  goal?: number;
  day?: number;
  place?: string;
  hold?: string;
  /** A planner's new snapshot. */
  snapshot?: number;
}

/** The way id of the walk derived from the map; declared routes are chosen by their own ids. */
export const DERIVED_WALK = "walk";

export interface GoInput {
  with?: readonly string[];
  to: string;
  /** A declared route id, or `walk` for the walk derived from the map. */
  route?: string;
  /** The first way of this mode. */
  mode?: string;
  /** A planner answer this go follows: recorded and cited as the departure's cause. */
  lookup?: string;
  /** An agent's citation carries the canonical query its lookup answered, so the world can recompute it. */
  query?: Record<string, unknown>;
  /** Waypoints, in order; the go then walks the map's way through them. */
  through?: ThroughEntry[];
  /** From an actor already on foot: leave the way where it stands and walk on from there. */
  replan?: true;
  /** Optional linked-group action: depart together (default), split off solo, or rejoin leader. */
  group?: "together" | "split" | "rejoin";
}

/** Why a `go` could not start. Closed and versioned, like the other act refusals. */
export type GoRefusal = "already_travelling" | "already_there" | "unknown_mode" | "no_way" | "lookup_mismatch";
/** Why a board or leave act could not happen at its tick. */
export type RideRefusal = "full" | "not_aboard" | "not_stopped" | "unknown_place";

/** An act a policy returns: the same envelope an agent sends through `world_act`. */
export interface GoAct {
  affordance: "affordance:go";
  input: GoInput;
}

/** Everything a policy is asked with. Never truth, the future or another actor's state. */
export interface Situation {
  now: GoalNow;
  senses: ActorObservations;
  notices: Notice[];
  /** The decision time it asked for has come. */
  due: boolean;
  /** Its own acts the world refused since it last decided, with why. */
  refused: { input: GoInput; code: GoRefusal }[];
  affordances: readonly string[];
}

export interface Decision {
  acts: GoAct[];
  /** The tick at whose end it wants to decide again. */
  next?: number;
}

/** A way between two places the static, public map offers, with its free-flow time. */
export interface TravelOption {
  /** The way id: a declared route id, or `walk` for the walk derived from the map. It names the way in `go` and keys habit. */
  key: string;
  mode: string;
  ticks: number;
  /** Intermediate transfer place when this option begins a multi-leg profile switch. */
  transferTo?: string;
}

/** Deep-clones a plain value and freezes every object and array in the copy. */
export const freezeClone = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(freezeClone)) as unknown as T;
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) copy[key] = freezeClone(entry);
  return Object.freeze(copy) as T;
};
