import type { MemberDraws } from "./cohort-members.js";
import { activeOn, arrivalOutcome, dayOf, deadlineOn, givesUpAt, type CompiledGoal, type DayGoal } from "./goal-time.js";
import { SECONDS_PER_DAY, type AgendaEntry, type AgendaObservation, type GoalState } from "./goal-types.js";

/** One goal on one day: it opens, then ends met, late or missed. */
interface Instance {
  /** The goal as written, shared by every day and every member. Its place and times may be the day's own, below. */
  goal: CompiledGoal;
  day: number;
  at: string;
  stay: number;
  opens: number | undefined;
  by: number | undefined;
  state: GoalState;
  /** Only visits or a closed instance need further state. */
  visited?: number;
  endsAt?: number;
}

const NO_REQUIRED_WAYPOINTS: readonly string[] = Object.freeze([]);

const asWritten = (goal: CompiledGoal): DayGoal => goal;

const requiredWaypoints = (goal: CompiledGoal): readonly string[] =>
  goal.through?.filter((entry): entry is string => typeof entry === "string") ?? NO_REQUIRED_WAYPOINTS;

const coversInOrder = (required: readonly string[], visited: readonly string[]): boolean => {
  let matched = 0;
  for (const place of visited) {
    if (matched === required.length) return true;
    if (required[matched] === place) matched += 1;
  }
  return matched === required.length;
};

export interface GoalOutcome {
  kind: "goal.met" | "goal.late" | "goal.missed";
  goal: number;
  day: number;
  place: string;
  by?: number;
  arrived?: number;
  minutesLate?: number;
}

/**
 * One actor's goals over the one world clock. Each goal opens one instance per active day:
 * at `not_before`, else when the day's previous goal ends, else at midnight. Instances are
 * made a day ahead so a policy can see tomorrow's first goal before midnight: at midnight for a
 * named actor, at its own `lead` into the day for a cohort member.
 */
export class ActorAgenda {
  private instances: Instance[] = [];
  private nextDay = 0;
  private observation?: AgendaObservation;

  /**
   * `resolve` gives a goal as the actor holds it on one day (a cohort member's own anchors and
   * spreads drawn for that day); by default every day's goal is the goal as written. A cohort's
   * agendas share one `resolve` and one `goals`, and each passes its own `member`.
   */
  constructor(private readonly goals: readonly CompiledGoal[],
    private readonly resolve: (goal: CompiledGoal, day: number, member: MemberDraws | undefined) => DayGoal = asWritten,
    /** How far into a day the next day's instances are made: 0 (midnight) for a named actor, spread for cohort members. */
    private readonly lead = 0, private readonly member?: MemberDraws) {}

  /** An independent copy, for a group of travellers that splits. */
  clone(): ActorAgenda {
    const copy = new ActorAgenda(this.goals, this.resolve, this.lead, this.member);
    copy.nextDay = this.nextDay;
    copy.instances.push(...this.instances.map((instance) => ({ ...instance })));
    return copy;
  }

  /** Opens and gives up instances at `simTime`; `here` is the place the actor stands at, if any. */
  advance(simTime: number, here: string | undefined, arrivedThrough?: readonly string[]): GoalOutcome[] {
    this.observation = undefined;
    const today = dayOf(simTime);
    for (; (this.nextDay - 1) * SECONDS_PER_DAY + this.lead <= simTime; this.nextDay += 1) {
      const day = this.nextDay;
      const start = day * SECONDS_PER_DAY;
      // The first day usually stays alone for many ticks. Size its array exactly.
      let count = this.instances.length;
      if (!count) this.instances = new Array<Instance>(this.goals.length);
      let first = true;
      for (const goal of this.goals) {
        if (!activeOn(goal, day)) continue;
        const held = this.resolve(goal, day, this.member);
        const opens = held.notBefore !== undefined ? start + held.notBefore : first ? start : undefined;
        this.instances[count++] = { goal, day, at: held.at, stay: held.stay, opens, by: deadlineOn(held, day), state: "upcoming" };
        first = false;
      }
      this.instances.length = count;
    }
    const outcomes: GoalOutcome[] = [];
    this.instances.forEach((instance, i) => {
      if (instance.state === "upcoming" && instance.opens === undefined) instance.opens = this.instances[i - 1]!.endsAt;
      if (instance.state === "upcoming" && instance.opens !== undefined && simTime >= instance.opens) {
        instance.state = "open";
        if (here === instance.at && this.waypointsMet(instance, arrivedThrough)) outcomes.push(this.close(instance, "met", simTime, simTime));
      }
      if (instance.state === "open" && simTime >= givesUpAt(instance.goal, instance.opens!, instance.by))
        outcomes.push(this.close(instance, "missed", simTime));
    });
    // Closed instances older than yesterday leave the agenda.
    for (let i = this.instances.length - 1; i >= 0; i -= 1) {
      const instance = this.instances[i]!;
      if (instance.day < today - 1 && instance.state !== "open" && instance.state !== "upcoming") this.instances.splice(i, 1);
    }
    return outcomes;
  }

  /** Records a waypoint pass or place visit from recorded movement against open goals. */
  visit(place: string): void {
    for (const instance of this.instances) {
      if (instance.state !== "open" || !instance.goal.through) continue;
      const visited = instance.visited ?? 0;
      if (requiredWaypoints(instance.goal)[visited] === place) instance.visited = visited + 1;
    }
  }

  /**
   * The actor arrived at `place`: the open goal there with the earliest deadline whose required
   * waypoints have been visited in order is met or late. One whose give-up time has come is not:
   * it ends missed.
   */
  arrive(place: string, simTime: number, passed?: readonly string[]): GoalOutcome | undefined {
    const open = this.instances.filter((instance) => instance.state === "open" && instance.at === place
      && simTime < givesUpAt(instance.goal, instance.opens!, instance.by)
      && this.waypointsMet(instance, passed))
      .sort((a, b) => (a.by ?? a.opens!) - (b.by ?? b.opens!))[0];
    const outcome = open && this.close(open, arrivalOutcome(open.goal, open.by, simTime), simTime, simTime);
    this.visit(place);
    return outcome;
  }

  private waypointsMet(instance: Instance, passed?: readonly string[]): boolean {
    const required = requiredWaypoints(instance.goal);
    return (instance.visited ?? 0) >= required.length || (passed !== undefined && coversInOrder(required, passed));
  }

  /** Share the agenda reading between engine ticks until an exposed field changes. */
  observe(): AgendaObservation {
    return this.observation ??= this.snapshot();
  }

  /** A detached reading for a single decision. */
  snapshot(): AgendaObservation {
    return {
      goals: this.instances.map((instance): AgendaEntry => ({
        goal: instance.goal.index, day: instance.day, at: instance.at,
        ...(instance.opens !== undefined && { opens: instance.opens }),
        ...(instance.by !== undefined && { by: instance.by }),
        ...(instance.goal.early !== undefined && { early: instance.goal.early }),
        late: instance.goal.late, give_up: instance.goal.giveUp, ...(instance.goal.takes && { takes: { ...instance.goal.takes } }),
        ...(instance.goal.through && { through: instance.goal.through.map((entry) => typeof entry === "string" ? entry : { ...entry }) }), state: instance.state
      }))
    };
  }

  /**
   * The earliest simulated time at which `advance` can change this agenda on its own: the next
   * midnight (a new day's instances), an opening or a give-up. Arrivals change it too, and are
   * told to it directly.
   */
  nextChange(): number {
    let next = (this.nextDay - 1) * SECONDS_PER_DAY + this.lead;
    for (const instance of this.instances) {
      if (instance.state === "upcoming" && instance.opens !== undefined) next = Math.min(next, instance.opens);
      if (instance.state === "open") next = Math.min(next, givesUpAt(instance.goal, instance.opens!, instance.by));
    }
    return next;
  }

  private close(instance: Instance, state: "met" | "late" | "missed", simTime: number, arrived?: number): GoalOutcome {
    this.observation = undefined;
    instance.state = state;
    instance.endsAt = state === "missed" ? simTime : simTime + instance.stay;
    const late = state === "late" && instance.by !== undefined ? Math.round((simTime - instance.by) / 60 * 100) / 100 : undefined;
    return {
      kind: `goal.${state}`, goal: instance.goal.index, day: instance.day, place: instance.at,
      ...(instance.by !== undefined && { by: instance.by }),
      ...(arrived !== undefined && { arrived }),
      ...(late !== undefined && { minutesLate: late })
    };
  }
}
