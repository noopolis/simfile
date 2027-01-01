import { parseDurationSeconds } from "../kernel/duration.js";
import type { SimfileGoal } from "../schema/goals.js";
import { SECONDS_PER_DAY, type GoalState } from "./goal-types.js";

const DEFAULT_GIVE_UP = 3600;

/** A goal with every time in seconds: times of day from midnight, spans as lengths. */
export interface CompiledGoal {
  index: number;
  at: string;
  by?: number;
  notBefore?: number;
  early?: number;
  late: number;
  giveUp: number;
  stay: number;
  days?: { every: number; on: readonly number[] };
  /** The actor's rule of thumb: about how long the trip takes, and how far its belief may be off. */
  takes?: { about: number; error: number };
  through?: SimfileGoal["through"];
}

/** What a goal is on one day: the place and times that can differ between days and members. */
export type DayGoal = Pick<CompiledGoal, "at" | "by" | "notBefore" | "stay">;

const timeOfDay = (clock: string): number => {
  const [hours, minutes] = clock.split(":").map(Number);
  return hours! * 3600 + minutes! * 60;
};
const span = (value: string | undefined): number | undefined => value === undefined ? undefined : parseDurationSeconds(value);

export const compileGoal = (goal: SimfileGoal, index: number): CompiledGoal => ({
  index,
  at: goal.at,
  ...(goal.by !== undefined && { by: timeOfDay(goal.by) }),
  ...(goal.not_before !== undefined && { notBefore: timeOfDay(goal.not_before) }),
  ...(goal.early !== undefined && { early: span(goal.early) }),
  late: span(goal.late) ?? 0,
  giveUp: span(goal.give_up) ?? DEFAULT_GIVE_UP,
  stay: span(goal.stay) ?? 0,
  ...(goal.days && { days: goal.days }),
  ...(goal.through && { through: goal.through }),
  ...(goal.takes !== undefined && { takes: typeof goal.takes === "string"
    ? { about: parseDurationSeconds(goal.takes), error: 0 } : { about: parseDurationSeconds(goal.takes.about), error: parseDurationSeconds(goal.takes.error) } })
});

/** Day `d` of the one world clock: `floor(sim_time / 24h)`. */
export const dayOf = (simTime: number): number => Math.floor(simTime / SECONDS_PER_DAY);

/** Whether a goal repeats on day `d`: every day, or `d mod every` listed in `on`. */
export const activeOn = (goal: CompiledGoal, day: number): boolean =>
  !goal.days || goal.days.on.includes(day % goal.days.every);

/**
 * The deadline of a goal's instance on `day`: that day's `by`, or the next day's when `by`
 * comes before the goal's own opening time (`not_before`, else midnight), so
 * "home by 01:00, not before 23:00" crosses midnight. A late previous goal never moves it:
 * the actor then leaves as soon as it can and arrives late, or misses the goal.
 */
export const deadlineOn = (goal: DayGoal, day: number): number | undefined => {
  if (goal.by === undefined) return undefined;
  const start = day * SECONDS_PER_DAY;
  return goal.by >= (goal.notBefore ?? 0) ? start + goal.by : start + SECONDS_PER_DAY + goal.by;
};

/** When an open instance gives up: `give_up` after its deadline, or after its opening without one. */
export const givesUpAt = (goal: CompiledGoal, opens: number, by: number | undefined): number =>
  (by ?? opens) + goal.giveUp;

/** The outcome of arriving at `arrived`: met by `by + late`, late after it. */
export const arrivalOutcome = (goal: CompiledGoal, by: number | undefined, arrived: number): Extract<GoalState, "met" | "late"> =>
  by === undefined || arrived <= by + goal.late ? "met" : "late";
