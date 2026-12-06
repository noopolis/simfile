import { activeOn, arrivalOutcome, dayOf, deadlineOn, givesUpAt, type CompiledGoal } from "./goal-time.js";
import { SECONDS_PER_DAY, type AgendaEntry, type AgendaObservation, type GoalState } from "./goal-types.js";

/** One goal on one day: it opens, then ends met, late or missed. */
interface Instance {
  goal: CompiledGoal;
  day: number;
  opens?: number;
  by?: number;
  state: GoalState;
  /** When the day's next goal may open: arrival plus stay, or the moment it was missed. */
  endsAt?: number;
}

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
 * made a day ahead so a policy can see tomorrow's first goal before midnight.
 */
export class ActorAgenda {
  private readonly instances: Instance[] = [];
  private nextDay = 0;

  constructor(private readonly goals: readonly CompiledGoal[]) {}

  /** Opens and gives up instances at `simTime`; `here` is the place the actor stands at, if any. */
  advance(simTime: number, here: string | undefined): GoalOutcome[] {
    const today = dayOf(simTime);
    for (; this.nextDay <= today + 1; this.nextDay += 1)
      for (const goal of this.goals) {
        if (!activeOn(goal, this.nextDay)) continue;
        const by = deadlineOn(goal, this.nextDay);
        this.instances.push({ goal, day: this.nextDay, state: "upcoming", ...(by !== undefined && { by }) });
      }
    const outcomes: GoalOutcome[] = [];
    this.instances.forEach((instance, i) => {
      if (instance.state === "upcoming" && instance.opens === undefined) instance.opens = this.openingOf(instance, i);
      if (instance.state === "upcoming" && instance.opens !== undefined && simTime >= instance.opens) {
        instance.state = "open";
        if (here === instance.goal.at) outcomes.push(this.close(instance, "met", simTime, simTime));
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

  /**
   * The actor arrived at `place`: the open goal there with the earliest deadline is met or
   * late. One whose give-up time has come is not: it ends missed.
   */
  arrive(place: string, simTime: number): GoalOutcome | undefined {
    const open = this.instances.filter((instance) => instance.state === "open" && instance.goal.at === place
      && simTime < givesUpAt(instance.goal, instance.opens!, instance.by))
      .sort((a, b) => (a.by ?? a.opens!) - (b.by ?? b.opens!))[0];
    return open && this.close(open, arrivalOutcome(open.goal, open.by, simTime), simTime, simTime);
  }

  observe(): AgendaObservation {
    return {
      goals: this.instances.map((instance): AgendaEntry => ({
        goal: instance.goal.index, day: instance.day, at: instance.goal.at,
        ...(instance.opens !== undefined && { opens: instance.opens }),
        ...(instance.by !== undefined && { by: instance.by }),
        ...(instance.goal.early !== undefined && { early: instance.goal.early }),
        late: instance.goal.late, give_up: instance.goal.giveUp, ...(instance.goal.takes && { takes: { ...instance.goal.takes } }),
        ...(instance.goal.through && { through: structuredClone(instance.goal.through) }), state: instance.state
      }))
    };
  }

  private openingOf(instance: Instance, index: number): number | undefined {
    const start = instance.day * SECONDS_PER_DAY;
    if (instance.goal.notBefore !== undefined) return start + instance.goal.notBefore;
    for (let i = index - 1; i >= 0; i -= 1) {
      const previous = this.instances[i]!;
      if (previous.day === instance.day) return previous.endsAt;
    }
    return start;
  }

  private close(instance: Instance, state: "met" | "late" | "missed", simTime: number, arrived?: number): GoalOutcome {
    instance.state = state;
    instance.endsAt = state === "missed" ? simTime : simTime + instance.goal.stay;
    const late = state === "late" && instance.by !== undefined ? Math.round((simTime - instance.by) / 60 * 100) / 100 : undefined;
    return {
      kind: `goal.${state}`, goal: instance.goal.index, day: instance.day, place: instance.goal.at,
      ...(instance.by !== undefined && { by: instance.by }),
      ...(arrived !== undefined && { arrived }),
      ...(late !== undefined && { minutesLate: late })
    };
  }
}
