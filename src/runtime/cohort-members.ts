import { parseDurationSeconds } from "../kernel/duration.js";
import { drawUnitForKey, normalQuantile } from "../kernel/stochastic.js";
import { memberId, PARAM_BOUNDS, parseMemberId, type ClockValue, type CohortGoal, type DurationValue, type NumberValue, type SimfileCohort, type WeightedPlaces } from "../schema/cohorts.js";
import type { Simfile } from "../schema/model.js";
import { DEFAULT_GROUP_COHESION } from "../schema/profiles.js";
import type { LinkedGroupSpec } from "./linked-groups.js";
import { compileGoal, type CompiledGoal } from "./goal-time.js";
import { SECONDS_PER_DAY } from "./goal-types.js";

/** One member's setup draws: where it starts, its own anchors and its parameters. */
export interface MemberSetup {
  id: string;
  cohort: string;
  index: number;
  /** `<cohort seed>:<index>`: the member's part of every draw key. */
  key: string;
  start: string;
  anchors: ReadonlyMap<string, string>;
  margin?: number;
  walkSpeed?: number;
  speed?: number;
  learn?: number;
}

type Form = "duration" | "clock" | "number";
type Value = DurationValue | ClockValue | NumberValue;

const clockSeconds = (value: string): number => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours! * 3600 + minutes! * 60;
};

const read = (form: Form, value: string | number): number =>
  typeof value === "number" ? value : form === "clock" && value.includes(":") ? clockSeconds(value) : parseDurationSeconds(value);

/**
 * One value from a fixed value or a frozen distribution, read in the field's own form, from one
 * unit draw, clamped to the field's bounds. Times are whole seconds.
 */
export const drawValue = (value: Value, form: Form, unit: () => number, bounds: { min: number; max: number }): number => {
  let drawn: number;
  if (typeof value === "string" || typeof value === "number") drawn = read(form, value);
  else if ("uniform" in value) {
    const [low, high] = value.uniform.map((end) => read(form, end));
    drawn = low! + (high! - low!) * unit();
  } else if ("normal" in value) {
    const [mean, spread] = value.normal;
    drawn = read(form, mean) + read(form === "clock" ? "duration" : form, spread) * normalQuantile(unit());
  } else drawn = -read(form, value.exponential) * Math.log(1 - unit());
  const clamped = Math.min(bounds.max, Math.max(bounds.min, drawn));
  return form === "number" ? clamped : Math.round(clamped);
};

/** A place drawn from weighted places: equal weights for a list, in the order written. */
export const pickPlace = (places: WeightedPlaces, unit: number): string => {
  const entries: [string, number][] = Array.isArray(places) ? places.map((place) => [place, 1]) : Object.entries(places);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let left = unit * total;
  for (const [place, weight] of entries) {
    if (left < weight) return place;
    left -= weight;
  }
  return entries.at(-1)![0];
};

const DAY = { min: 0, max: SECONDS_PER_DAY - 1 };
const SPAN = { min: 0, max: Number.POSITIVE_INFINITY };

interface CohortEntry {
  id: string;
  spec: SimfileCohort;
  seed: string;
  start: string;
  /** Each goal with its fixed fields compiled; `at`, `by`, `not_before` and `stay` resolved per member per day. */
  goals: { base: CompiledGoal; spec: CohortGoal }[];
}

/**
 * Every cohort's members, expanded from the run seed on demand. Setup draws key
 * `run_seed:<kind>:<cohort seed>:<index>:<key>` and goal draws
 * `run_seed:goal:<cohort seed>:<index>:<goal>:<day>:<key>`, so growing a cohort keeps its first
 * members' draws (prefix stability) and adding a cohort changes no other draw.
 */
export class CohortMembers {
  private readonly cohorts = new Map<string, CohortEntry>();
  private readonly setups = new Map<string, MemberSetup>();
  private readonly seed: string;
  readonly cohortGroups: readonly LinkedGroupSpec[];
  private readonly leaderByMember = new Map<string, string>();

  constructor(simfile: Pick<Simfile, "cohorts">, seed: string) {
    this.seed = seed.trim();
    const groups: LinkedGroupSpec[] = [];
    for (const id of Object.keys(simfile.cohorts ?? {}).sort()) {
      const spec = simfile.cohorts![id]!;
      const cohortSeed = spec.seed ?? id;
      this.cohorts.set(id, {
        id, spec, seed: cohortSeed, start: spec.start ?? Object.keys(spec.anchors)[0]!,
        goals: spec.goals.map((goal, index) => ({
          spec: goal,
          base: compileGoal({ ...goal, at: typeof goal.at === "string" ? goal.at : "", by: undefined, not_before: undefined, stay: undefined }, index)
        }))
      });
      if (spec.group_size !== undefined) {
        let cursor = 0, groupIndex = 0;
        while (cursor < spec.count) {
          const drawn = typeof spec.group_size === "number"
            ? spec.group_size
            : spec.group_size.uniform[0] + Math.floor(
              drawUnitForKey(`${this.seed}:group:${cohortSeed}:${groupIndex}`)
              * (spec.group_size.uniform[1] - spec.group_size.uniform[0] + 1)
            );
          const size = Math.min(drawn, spec.count - cursor);
          if (size >= 2) {
            const members = Array.from({ length: size }, (_, k) => memberId(id, cursor + k));
            const leader = members[0]!;
            groups.push({
              id: `${id}#${groupIndex}`, leader, members,
              cohesion: spec.cohesion ?? DEFAULT_GROUP_COHESION,
              split: spec.split ?? "never",
              rejoin: spec.rejoin ?? "at_destination"
            });
            for (const m of members) this.leaderByMember.set(m, leader);
          }
          cursor += size;
          groupIndex += 1;
        }
      }
    }
    this.cohortGroups = groups;
  }

  get size(): number {
    let total = 0;
    for (const cohort of this.cohorts.values()) total += cohort.spec.count;
    return total;
  }

  /** Cohort ids in order. */
  get cohortIds(): string[] {
    return [...this.cohorts.keys()];
  }

  cohort(id: string): SimfileCohort | undefined {
    return this.cohorts.get(id)?.spec;
  }

  /** Member ids, ordered by cohort id, then numeric index. */
  *ids(): Generator<string> {
    for (const cohort of this.cohorts.values()) for (let index = 0; index < cohort.spec.count; index += 1) yield memberId(cohort.id, index);
  }

  /** The cohort of a member id, if the id names a member of a declared cohort. */
  cohortOf(id: string): string | undefined {
    const known = this.setups.get(id);
    if (known) return known.cohort;
    const parsed = parseMemberId(id);
    const cohort = parsed && this.cohorts.get(parsed.cohort);
    return cohort && parsed!.index < cohort.spec.count ? cohort.id : undefined;
  }

  private unit(kind: string, key: string, name: string): number {
    return drawUnitForKey(`${this.seed}:${kind}:${key}:${name}`);
  }

  /** A member's setup draws, made once and kept. */
  setup(id: string): MemberSetup | undefined {
    const known = this.setups.get(id);
    if (known) return known;
    const parsed = parseMemberId(id), cohort = parsed && this.cohorts.get(parsed.cohort);
    if (!cohort || parsed!.index >= cohort.spec.count) return undefined;
    const key = `${cohort.seed}:${parsed!.index}`;
    const leaderId = this.leaderByMember.get(id);
    const leaderSetup = leaderId !== undefined && leaderId !== id ? this.setup(leaderId) : undefined;
    const anchors = leaderSetup
      ? leaderSetup.anchors
      : new Map(Object.entries(cohort.spec.anchors).map(([name, places]) => [name, pickPlace(places, this.unit("anchor", key, name))]));
    const params = cohort.spec.params;
    const param = (name: keyof typeof PARAM_BOUNDS, form: Form) => {
      const value = params[name];
      return value === undefined ? undefined : drawValue(value, form, () => this.unit("param", key, name), PARAM_BOUNDS[name]);
    };
    const margin = param("margin", "duration"), walkSpeed = param("walk_speed", "number"), speed = param("speed", "number"), learn = param("learn", "number");
    const setup: MemberSetup = { id, cohort: cohort.id, index: parsed!.index, key, start: anchors.get(cohort.start)!, anchors,
      ...(margin !== undefined && { margin }), ...(walkSpeed !== undefined && { walkSpeed }),
      ...(speed !== undefined && { speed }), ...(learn !== undefined && { learn }) };
    this.setups.set(id, setup);
    return setup;
  }

  /** Every place a member's goals can name on any day: its own anchors, weighted places and places written. */
  goalPlaces(member: MemberSetup): string[] {
    const places = new Set<string>();
    for (const { spec } of this.cohorts.get(member.cohort)!.goals) {
      if (typeof spec.at !== "string") for (const place of Object.keys(spec.at)) places.add(place);
      else places.add(member.anchors.get(spec.at) ?? spec.at);
    }
    return [...places].sort();
  }

  /**
   * When in its day a member learns of the next day's goals: a time of day of its own, spread
   * evenly across members by index, so a cohort does not all wake at midnight.
   */
  agendaLead(member: MemberSetup): number {
    return Math.floor(((member.index * 0.6180339887498949) % 1) * SECONDS_PER_DAY);
  }

  /** A cohort's goals with their fixed fields: the days they repeat on, windows, waypoints. */
  goals(cohort: string): CompiledGoal[] {
    return this.cohorts.get(cohort)?.goals.map((goal) => goal.base) ?? [];
  }

  /** A member's goal `goal` as it holds it on `day`: its own anchors, and spreads drawn for that day. */
  goalOn(member: MemberSetup, goal: number, day: number): CompiledGoal {
    const leaderId = this.leaderByMember.get(member.id);
    const source = leaderId !== undefined && leaderId !== member.id ? this.setup(leaderId)! : member;
    const { base, spec } = this.cohorts.get(source.cohort)!.goals[goal]!;
    const unit = (name: string) => () => drawUnitForKey(`${this.seed}:goal:${source.key}:${goal}:${day}:${name}`);
    const at = typeof spec.at !== "string" ? pickPlace(spec.at, unit("at")()) : source.anchors.get(spec.at) ?? spec.at;
    const by = spec.by === undefined ? undefined : drawValue(spec.by, "clock", unit("by"), DAY);
    const notBefore = spec.not_before === undefined ? undefined : drawValue(spec.not_before, "clock", unit("not_before"), DAY);
    const stay = spec.stay === undefined ? 0 : drawValue(spec.stay, "duration", unit("stay"), SPAN);
    return { ...base, at, stay, ...(by !== undefined && { by }), ...(notBefore !== undefined && { notBefore }) };
  }
}
