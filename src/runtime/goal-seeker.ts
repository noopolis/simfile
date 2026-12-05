import { parseDurationSeconds } from "../kernel/duration.js";
import { normalQuantile } from "../kernel/stochastic.js";
import type { GoalSeekerPolicy } from "../schema/goals.js";
import type { AgendaEntry, Decision, GoAct, Situation, TravelOption } from "./goal-types.js";
import type { PlannerAnswer, PlannerQueryInput } from "./route-planner.js";

const DEFAULT_LEARN = 0.5;

/** A goal_seeker's private memory: smoothed travel ticks per origin, destination and way. */
export interface HabitStore {
  habit: Map<string, number>;
}

export const habitKey = (from: string, to: string, option: string): string => `${from}>${to}>${option}`;

/** One unit draw in [0, 1) from the actor's own seeded stream, by key. */
export type PolicyDraw = (key: string) => number;

/** What the static, public map tells a policy: the ways between two places and the tick length. */
export interface PublicMap {
  secondsPerTick: number;
  options(from: string, to: string): readonly TravelOption[];
}

/** The route planner a goal_seeker with `estimate: planner` asks, through its granted sense. */
export interface PlannerAccess {
  ask(input: PlannerQueryInput): PlannerAnswer | null;
  /** The modes ways in this world can have. */
  modes: readonly string[];
}

export interface CompiledGoalSeeker {
  /** The margin in seconds for one trip; drawn trips read the actor's stream. */
  margin(draw: PolicyDraw, key: string): number;
  /** Whether the margin is drawn per trip, which makes the policy stochastic. */
  stochastic: boolean;
  learn: number;
  preference(mode: string): number;
}

export const compileGoalSeeker = (policy: GoalSeekerPolicy): CompiledGoalSeeker => {
  const margin = policy.margin;
  const seconds = (value: string) => parseDurationSeconds(value);
  const drawn = (unit: (u: number) => number) => (draw: PolicyDraw, key: string) => Math.max(0, unit(draw(key)));
  return {
    margin: margin === undefined ? () => 0
      : typeof margin === "string" ? () => seconds(margin)
        : "uniform" in margin ? drawn((u) => seconds(margin.uniform[0]) + (seconds(margin.uniform[1]) - seconds(margin.uniform[0])) * u)
          : "normal" in margin ? drawn((u) => seconds(margin.normal[0]) + seconds(margin.normal[1]) * normalQuantile(u))
            : drawn((u) => -seconds(margin.exponential) * Math.log(1 - u)),
    stochastic: margin !== undefined && typeof margin !== "string",
    learn: policy.learn ?? DEFAULT_LEARN,
    preference: (mode) => policy.modes?.[mode] ?? 1
  };
};

/** Moves a habit toward one trip's actual ticks: `habit + learn * (actual - habit)`. */
export const learnHabit = (store: HabitStore, key: string, prior: number, actual: number, learn: number): void => {
  const habit = store.habit.get(key) ?? prior;
  store.habit.set(key, habit + learn * (actual - habit));
};

const deadline = (entry: AgendaEntry): number => entry.by ?? entry.opens!;

/** The act that sets off on an answer's first leg, citing its lookup. */
const follow = (answer: PlannerAnswer): GoAct =>
  ({ affordance: "affordance:go", input: { to: answer.legs[0]!.to, route: answer.legs[0]!.way, lookup: answer.lookup } });

/**
 * With a planner: for each mode it prefers, the journey leaving last that still arrives by
 * `by - ahead` (or, when that has passed or the goal has no `by`, the one arriving first from
 * now); the least of the time it must leave ahead divided by the preference of the journey's
 * first ridden mode wins. Journeys that still arrive in time beat late ones.
 */
const planJourney = (policy: CompiledGoalSeeker, planner: PlannerAccess, situation: Situation, target: AgendaEntry,
  ahead: number, refused: ReadonlySet<string>, secondsPerTick: number): { answer: PlannerAnswer; leaveAt: number } | undefined => {
  // Its act lands at the next tick: the earliest it can leave, and so when a late journey is asked to leave.
  const earliest = Math.max((situation.now.tick + 1) * secondsPerTick, target.opens!);
  const arriveBy = target.by === undefined ? undefined : target.by - ahead;
  let best: { answer: PlannerAnswer; leaveAt: number; late: boolean; cost: number } | undefined;
  for (const mode of [...planner.modes].sort()) {
    if (policy.preference(mode) <= 0) continue;
    let answer = arriveBy === undefined ? null : planner.ask({ to: target.at, arrive_by: arriveBy, mode });
    if (!answer || answer.depart < earliest) answer = planner.ask({ to: target.at, depart_at: earliest, mode });
    const first = answer?.legs[0];
    if (!answer || !first || refused.has(`${first.to}>${first.way}`)) continue;
    const ridden = answer.legs.find((leg) => leg.mode !== "walk")?.mode ?? "walk";
    const preference = policy.preference(ridden);
    if (preference <= 0) continue;
    const leaveAt = Math.max(earliest, answer.depart), late = arriveBy !== undefined && answer.arrive > arriveBy;
    const cost = ((late || arriveBy === undefined ? answer.arrive : arriveBy) - leaveAt) / preference;
    if (!best || (best.late && !late) || (best.late === late && cost < best.cost)) best = { answer, leaveAt, late, cost };
  }
  return best;
};

/**
 * The built-in goal_seeker. It works toward the open or coming goal with the earliest
 * deadline that is somewhere else, picks the way whose estimate (its habit, which starts
 * from the goal's rule of thumb, else the map's free-flow time) divided by its mode
 * preference is least, and leaves when
 * now >= by - estimate - margin, never before the goal opens and never more than `early`
 * ahead. It reads only its situation, its store and its draws.
 */
export const decideGoalSeeker = (
  policy: CompiledGoalSeeker,
  map: PublicMap,
  situation: Situation,
  store: HabitStore,
  draw: PolicyDraw,
  planner?: PlannerAccess
): Decision => {
  const here = situation.senses["sense:here"], agenda = situation.senses["sense:agenda"];
  if (!here || !agenda || !("place" in here) || !situation.affordances.includes("affordance:go")) return { acts: [] };
  const target = agenda.goals
    .filter((entry) => (entry.state === "open" || entry.state === "upcoming") && entry.opens !== undefined && entry.at !== here.place)
    .sort((a, b) => deadline(a) - deadline(b) || a.opens! - b.opens! || a.day - b.day || a.goal - b.goal)[0];
  if (!target) return { acts: [] };
  const spt = map.secondsPerTick;
  // A way the world just refused for this place is not tried again in this decision.
  const refused = new Set(situation.refused.map((entry) => `${entry.input.to}>${entry.input.route}`));
  const margin = policy.margin(draw, `${target.goal}:${target.day}:margin`);
  const ahead = target.early === undefined ? margin : Math.min(margin, target.early);
  const planned = planner && planJourney(policy, planner, situation, target, ahead, refused, spt);
  if (planned) {
    const leaveTick = Math.ceil(planned.leaveAt / spt - 1e-9);
    return leaveTick > situation.now.tick + 1 ? { acts: [], next: leaveTick - 1 } : { acts: [follow(planned.answer)] };
  }
  // A rule of thumb is the actor's own belief about the trip as it usually makes it (the way the map
  // makes best for it), off by its own drawn error; other ways are believed in proportion to the
  // map's free-flow times. Experience then refines each.
  const thumb = target.takes && Math.max(spt, target.takes.about + (target.takes.error > 0 ? (2 * draw(`${target.goal}:thumb`) - 1) * target.takes.error : 0));
  const options = map.options(here.place, target.at);
  const usual = options.filter((option) => policy.preference(option.mode) > 0)
    .reduce<TravelOption | undefined>((best, option) => !best || option.ticks / policy.preference(option.mode) < best.ticks / policy.preference(best.mode) ? option : best, undefined);
  let best: { option: TravelOption; estimate: number; perceived: number } | undefined;
  for (const option of options) {
    const key = habitKey(here.place, target.at, option.key);
    if (thumb !== undefined && usual && !store.habit.has(key)) store.habit.set(key, option.ticks * thumb / (usual.ticks * spt));
    const preference = policy.preference(option.mode);
    if (preference <= 0 || refused.has(`${target.at}>${option.key}`)) continue;
    const estimate = (store.habit.get(key) ?? option.ticks) * spt;
    const perceived = estimate / preference;
    if (!best || perceived < best.perceived) best = { option, estimate, perceived };
  }
  if (!best) return { acts: [] };
  const leaveAt = target.by === undefined ? target.opens! : Math.max(target.opens!, target.by - best.estimate - ahead);
  const leaveTick = Math.ceil(leaveAt / spt - 1e-9);
  if (leaveTick > situation.now.tick + 1) return { acts: [], next: leaveTick - 1 };
  // The act names the chosen way itself, so the way travelled is the way chosen and the habit it learns.
  return { acts: [{ affordance: "affordance:go", input: { to: target.at, route: best.option.key } }] };
};
