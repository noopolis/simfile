// The behavior contract every actor with goals shares: what it senses, what it is
// told has changed, and what it can do. Mechanical policies and external agents get
// exactly these values; only who reads them differs.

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
  state: GoalState;
}

export interface AgendaObservation {
  goals: AgendaEntry[];
  /** An agent's notices since it last observed its agenda. */
  notices?: Notice[];
}

/** `sense:here`: the place the actor is at, or the trip it is on and what holds it. */
export type HereObservation =
  | { place: string }
  | { travelling: { from: string; to: string; progress?: number; hold?: string } };

export interface ActorObservations {
  "sense:agenda"?: AgendaObservation;
  "sense:here"?: HereObservation;
}

/** A change in a granted sense. The kinds are closed and versioned. */
export const NOTICE_KINDS = [
  "goal.added", "goal.opened", "goal.met", "goal.late", "goal.missed",
  "here.left", "here.arrived", "here.held", "here.moving"
] as const;
export type NoticeKind = typeof NOTICE_KINDS[number];

export interface Notice {
  kind: NoticeKind;
  sense: "sense:agenda" | "sense:here";
  goal?: number;
  day?: number;
  place?: string;
  hold?: string;
}

export interface GoInput {
  to: string;
  route?: string;
  mode?: string;
}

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
  affordances: readonly string[];
}

export interface Decision {
  acts: GoAct[];
  /** The tick at whose end it wants to decide again. */
  next?: number;
}

/** A way between two places the static, public map offers, with its free-flow time. */
export interface TravelOption {
  /** Habit key: the route id, or `walk` for a walk derived from the map. */
  key: string;
  route?: string;
  mode: string;
  ticks: number;
}
