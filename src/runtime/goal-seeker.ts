import { parseDurationSeconds } from "../kernel/duration.js";
import { normalQuantile } from "../kernel/stochastic.js";
import { throughPlace, type GoalSeekerPolicy, type ThroughEntry } from "../schema/goals.js";
import { DERIVED_WALK, type AgendaEntry, type Decision, type GoAct, type Situation, type TravelOption } from "./goal-types.js";
import type { PlannerAnswer, PlannerQueryInput } from "./route-planner.js";

const DEFAULT_LEARN = 0.5;

/** A goal_seeker's private memory: smoothed travel ticks per origin, destination and way. */
export interface HabitStore {
  /** Made at the first habit: most travelling groups never write one. */
  habit?: Map<string, number>;
  /** The way it last set off on, so a trip that fails can be avoided. */
  going?: { from: string; to: string; way: string };
  /** Ways that failed a goal instance, as `<goal>:<day>|<from>><to>><way>`: avoided until that goal ends. */
  avoid?: Set<string>;
}

export const habitKey = (from: string, to: string, option: string): string => `${from}>${to}>${option}`;

/** The way a habit is kept under: a walk through waypoints is its own way. */
export const habitWay = (way: string, through?: readonly ThroughEntry[]): string =>
  through && through.length > 0 ? `${way}+${through.map(throughPlace).join("+")}` : way;


/** One unit draw in [0, 1) from the actor's own seeded stream, by key. */
export type PolicyDraw = (key: string) => number;

/** What the static, public map tells a policy: the ways between two places and the tick length. */
export interface PublicMap {
  secondsPerTick: number;
  options(from: string, to: string, through?: readonly ThroughEntry[]): readonly TravelOption[];
  /** Alternate open resting place when held by a full destination (`rest_capacity`). */
  alternateRest?(from: string, fullPlace: string, goalPlace: string): string | undefined;
}

/** The route planner a goal_seeker with `estimate: planner` asks, through its granted sense. */
export interface PlannerAccess {
  ask(input: PlannerQueryInput): PlannerAnswer | null;
  /** Materializes the canonical lookup for the winning answer when a departure act is emitted. */
  commit?(answer: PlannerAnswer): PlannerAnswer;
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
  /** Whether it changes course on the way when a sensed hold stops it. */
  replan: boolean;
}

/** A cohort member's own drawn parameters, which replace its policy's. */
export interface GoalSeekerOverrides {
  /** A margin in seconds, fixed for the member. */
  margin?: number;
  learn?: number;
}

export const compileGoalSeeker = (policy: GoalSeekerPolicy, own: GoalSeekerOverrides = {}): CompiledGoalSeeker => {
  const margin = own.margin !== undefined ? `${own.margin}s` : policy.margin;
  const seconds = (value: string) => parseDurationSeconds(value);
  const drawn = (unit: (u: number) => number) => (draw: PolicyDraw, key: string) => Math.max(0, unit(draw(key)));
  return {
    margin: margin === undefined ? () => 0
      : typeof margin === "string" ? () => seconds(margin)
        : "uniform" in margin ? drawn((u) => seconds(margin.uniform[0]) + (seconds(margin.uniform[1]) - seconds(margin.uniform[0])) * u)
          : "normal" in margin ? drawn((u) => seconds(margin.normal[0]) + seconds(margin.normal[1]) * normalQuantile(u))
            : drawn((u) => -seconds(margin.exponential) * Math.log(1 - u)),
    stochastic: margin !== undefined && typeof margin !== "string",
    learn: own.learn ?? policy.learn ?? DEFAULT_LEARN,
    preference: (mode) => policy.modes?.[mode] ?? 1,
    replan: policy.replan ?? false
  };
};

/** Moves a habit toward one trip's actual ticks: `habit + learn * (actual - habit)`. */
export const learnHabit = (store: HabitStore, key: string, prior: number, actual: number, learn: number): void => {
  const habit = store.habit?.get(key) ?? prior;
  (store.habit ??= new Map()).set(key, habit + learn * (actual - habit));
};

const deadline = (entry: AgendaEntry): number => entry.by ?? entry.opens!;

/** The act that sets off on an answer's first leg, citing its lookup. */
const follow = (answer: PlannerAnswer): GoAct => {
  const [leg] = answer.legs;
  return {
    affordance: "affordance:go",
    input: {
      to: leg!.to, route: leg!.way, lookup: answer.lookup,
      ...(leg!.way === DERIVED_WALK && leg!.mode !== "walk" && { mode: leg!.mode }),
      ...(leg!.through && { through: leg!.through })
    }
  };
};

/**
 * With a planner: for each mode it prefers, the journey leaving last that still arrives by
 * `by - ahead` (or, when that has passed or the goal has no `by`, the one arriving first from
 * now). Journeys compare on-time first, then by time over the ridden mode's preference. A drive
 * back to a parked car is the exception: against it, the more preferred mode wins, so a late drive
 * home beats an on-time walk that would leave the car behind.
 */
const planJourney = (policy: CompiledGoalSeeker, planner: PlannerAccess, situation: Situation, target: AgendaEntry,
  ahead: number, refused: ReadonlySet<string>, secondsPerTick: number): { answer: PlannerAnswer; leaveAt: number } | undefined => {
  // Its act lands at the next tick: the earliest it can leave, and so when a late journey is asked to leave.
  const earliest = Math.max((situation.now.tick + 1) * secondsPerTick, target.opens!);
  const arriveBy = target.by === undefined ? undefined : target.by - ahead;
  let best: { answer: PlannerAnswer; leaveAt: number; late: boolean; cost: number; preference: number; parked: boolean } | undefined;
  for (const mode of [...planner.modes].sort()) {
    if (policy.preference(mode) <= 0) continue;
    const through = target.through && { through: target.through };
    let answer = arriveBy === undefined ? null : planner.ask({ to: target.at, arrive_by: arriveBy, mode, ...through });
    if (!answer || answer.depart < earliest) answer = planner.ask({ to: target.at, depart_at: earliest, mode, ...through });
    const first = answer?.legs[0];
    if (!answer || !first || refused.has(`${first.to}>${first.way}`)) continue;
    // A walk to the parked car, then the drive, rides the car. Scoring only the walk would make
    // leaving the car look as good as driving it home. A journey with a service ride changes mode
    // at its stops instead: it rides the service.
    const hasRide = answer.legs.some((leg) => leg.ride);
    const returnLeg = hasRide ? undefined : answer.legs.find((leg) => leg.mode !== first.mode);
    const ridden = returnLeg?.mode ?? answer.legs.find((leg) => leg.way !== DERIVED_WALK)?.mode ?? first.mode;
    const preference = policy.preference(ridden);
    if (preference <= 0) continue;
    const leaveAt = Math.max(earliest, answer.depart), late = arriveBy !== undefined && answer.arrive > arriveBy;
    const cost = ((late || arriveBy === undefined ? answer.arrive : arriveBy) - leaveAt) / preference;
    // A parked vehicle taken back: a switch into a more preferred mode, or a derived drive from here.
    const parked = !hasRide && (returnLeg !== undefined || (first.way === DERIVED_WALK && first.mode !== "walk"))
      && preference > policy.preference(returnLeg ? first.mode : "walk");
    const better = !best
      || ((parked || best.parked) && preference !== best.preference ? preference > best.preference
        : (best.late && !late) || (best.late === late && cost < best.cost));
    if (better) best = { answer, leaveAt, late, cost, preference, parked };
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
  if (!here || !agenda || !situation.affordances.includes("affordance:go")) return { acts: [] };
  const at = "place" in here ? here.place : undefined;
  const target = agenda.goals
    .filter((entry) => (entry.state === "open" || entry.state === "upcoming") && entry.opens !== undefined
      && (entry.at !== at || (entry.through?.some((waypoint) => typeof waypoint === "string") ?? false)))
    .sort((a, b) => deadline(a) - deadline(b) || a.opens! - b.opens! || a.day - b.day || a.goal - b.goal)[0];
  if (!target) return { acts: [] };
  if (at === undefined) return policy.replan ? replan(map, situation, store, target) : { acts: [] };
  const spt = map.secondsPerTick;
  // A way the world just refused for this place is not tried again in this decision, nor one that failed this goal.
  const refused = new Set(situation.refused.map((entry) => `${entry.input.to}>${entry.input.route}`));
  const failed = `${target.goal}:${target.day}|${at}>`;
  for (const key of store.avoid ?? []) if (key.startsWith(failed)) refused.add(key.slice(failed.length));
  const margin = policy.margin(draw, `${target.goal}:${target.day}:margin`);
  const ahead = target.early === undefined ? margin : Math.min(margin, target.early);
  const planned = planner && planJourney(policy, planner, situation, target, ahead, refused, spt);
  if (planned) {
    const leaveTick = Math.ceil(planned.leaveAt / spt - 1e-9);
    if (leaveTick > situation.now.tick + 1) return { acts: [], next: leaveTick - 1 };
    const act = follow(planner.commit ? planner.commit(planned.answer) : planned.answer);
    store.going = { from: at, to: act.input.to, way: act.input.route! };
    return { acts: [act] };
  }
  // A rule of thumb is the actor's own belief about the trip as it usually makes it (the way the map
  // makes best for it), off by its own drawn error; other ways are believed in proportion to the
  // map's free-flow times. Experience then refines each.
  const thumb = target.takes && Math.max(spt, target.takes.about + (target.takes.error > 0 ? (2 * draw(`${target.goal}:thumb`) - 1) * target.takes.error : 0));
  const options = map.options(at, target.at, target.through);
  const usual = options.filter((option) => policy.preference(option.mode) > 0)
    .reduce<TravelOption | undefined>((best, option) => !best || option.ticks / policy.preference(option.mode) < best.ticks / policy.preference(best.mode) ? option : best, undefined);
  let best: { option: TravelOption; estimate: number; perceived: number } | undefined;
  for (const option of options) {
    const key = habitKey(at, target.at, habitWay(option.key, target.through));
    if (thumb !== undefined && usual && !store.habit?.has(key)) (store.habit ??= new Map()).set(key, option.ticks * thumb / (usual.ticks * spt));
    const preference = policy.preference(option.mode);
    if (preference <= 0 || refused.has(`${target.at}>${option.key}`)) continue;
    const estimate = (store.habit?.get(key) ?? option.ticks) * spt;
    const perceived = estimate / preference;
    if (!best || perceived < best.perceived) best = { option, estimate, perceived };
  }
  if (!best) return { acts: [] };
  const leaveAt = target.by === undefined ? target.opens! : Math.max(target.opens!, target.by - best.estimate - ahead);
  const leaveTick = Math.ceil(leaveAt / spt - 1e-9);
  if (leaveTick > situation.now.tick + 1) return { acts: [], next: leaveTick - 1 };
  // The act names the chosen way itself, so the way travelled is the way chosen and the habit it learns.
  const dest = best.option.transferTo ?? target.at;
  store.going = { from: at, to: dest, way: best.option.key };
  return {
    acts: [{
      affordance: "affordance:go",
      input: {
        to: dest, route: best.option.key,
        ...(best.option.key === DERIVED_WALK && best.option.mode !== "walk" && { mode: best.option.mode }),
        ...(!best.option.transferTo && target.through && { through: target.through })
      }
    }]
  };
};

const replan = (map: PublicMap, situation: Situation, store: HabitStore, target: AgendaEntry): Decision => {
  const here = situation.senses["sense:here"];
  if (!here || !("travelling" in here)) return { acts: [] };
  const held = situation.notices.find((notice) => notice.kind === "here.held" && (notice.hold === "blocked" || notice.hold === "full"))?.hold;
  const going = store.going, origin = here.travelling.from;
  if (!held || !going) return { acts: [] };
  if (held === "full" && map.alternateRest) {
    const alt = map.alternateRest(origin, here.travelling.to, target.at);
    if (alt) {
      store.going = { from: origin, to: alt, way: DERIVED_WALK };
      return { acts: [{ affordance: "affordance:go", input: { to: alt, route: DERIVED_WALK, replan: true } }] };
    }
  }
  const others = map.options(origin, target.at, target.through).filter((option) => held === "full" ? (option.key === DERIVED_WALK || option.mode === "walk") : option.key !== going.way);
  if (others.length === 0) return { acts: [] };
  (store.avoid ??= new Set()).add(`${target.goal}:${target.day}|${going.from}>${going.to}>${going.way}`);
  const to = held === "blocked" ? origin : target.at;
  store.going = { from: origin, to, way: "walk" };
  return { acts: [{ affordance: "affordance:go", input: { to, route: "walk", replan: true, ...(held === "full" && target.through && { through: target.through }) } }] };
};
