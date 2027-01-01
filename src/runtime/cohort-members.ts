import { parseDurationSeconds } from "../kernel/duration.js";
import { drawUnitForKey, normalQuantile } from "../kernel/stochastic.js";
import { memberId, PARAM_BOUNDS, parseMemberId, type ClockValue, type CohortGoal, type DurationValue, type NumberValue, type SimfileCohort, type WeightedPlaces } from "../schema/cohorts.js";
import type { Simfile } from "../schema/model.js";
import { DEFAULT_GROUP_COHESION } from "../schema/profiles.js";
import type { LinkedGroupSpec } from "./linked-groups.js";
import { compileGoal, type CompiledGoal, type DayGoal } from "./goal-time.js";
import { SECONDS_PER_DAY } from "./goal-types.js";

/** One member's setup draws: where it starts, its own anchors and its parameters. */
export interface MemberSetup extends MemberDraws {
  id: string;
  /** The member's part of every draw key. */
  key: string;
  start: string;
  anchors: ReadonlyMap<string, string>;
}

/** Travelling groups only need the leader's parameters and draw coordinates. */
export interface MemberDraws {
  cohort: string;
  index: number;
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

/** A value read once, drawing from one unit draw when it is a distribution. */
export type ValueDraw = (unit: () => number) => number;

/**
 * One value from a fixed value or a frozen distribution, read in the field's own form, from one
 * unit draw, clamped to the field's bounds. Times are whole seconds. The text is read once, so a
 * cohort's members draw without parsing it again.
 */
export const valueDraw = (value: Value, form: Form, bounds: { min: number; max: number }): ValueDraw => {
  const clamp = (drawn: number): number => {
    const clamped = Math.min(bounds.max, Math.max(bounds.min, drawn));
    return form === "number" ? clamped : Math.round(clamped);
  };
  if (typeof value === "string" || typeof value === "number") {
    const fixed = clamp(read(form, value));
    return () => fixed;
  }
  if ("uniform" in value) {
    const [low, high] = value.uniform.map((end) => read(form, end)) as [number, number];
    return (unit) => clamp(low + (high - low) * unit());
  }
  if ("normal" in value) {
    const mean = read(form, value.normal[0]), spread = read(form === "clock" ? "duration" : form, value.normal[1]);
    return (unit) => clamp(mean + spread * normalQuantile(unit()));
  }
  const scale = read(form, value.exponential);
  return (unit) => clamp(-scale * Math.log(1 - unit()));
};

/** One value from a fixed value or a frozen distribution (see `valueDraw`). */
export const drawValue = (value: Value, form: Form, unit: () => number, bounds: { min: number; max: number }): number =>
  valueDraw(value, form, bounds)(unit);

type Weighted = { places: string[]; weights: number[]; total: number };

const weighted = (places: WeightedPlaces): Weighted => {
  const entries: [string, number][] = Array.isArray(places) ? places.map((place) => [place, 1]) : Object.entries(places);
  return { places: entries.map(([place]) => place), weights: entries.map(([, weight]) => weight), total: entries.reduce((sum, [, weight]) => sum + weight, 0) };
};

const pickIndex = ({ weights, total }: Weighted, unit: number): number => {
  let left = unit * total;
  for (let i = 0; i < weights.length; i += 1) {
    if (left < weights[i]!) return i;
    left -= weights[i]!;
  }
  return weights.length - 1;
};

/** A place drawn from weighted places: equal weights for a list, in the order written. */
export const pickPlace = (places: WeightedPlaces, unit: number): string => {
  const options = weighted(places);
  return options.places[pickIndex(options, unit)]!;
};

const DAY = { min: 0, max: SECONDS_PER_DAY - 1 };
const SPAN = { min: 0, max: Number.POSITIVE_INFINITY };

interface CompiledCohortGoal {
  base: CompiledGoal;
  spec: CohortGoal;
  at?: Weighted;
  by?: ValueDraw;
  notBefore?: ValueDraw;
  stay?: ValueDraw;
}

interface CohortEntry {
  id: string;
  spec: SimfileCohort;
  seed: string;
  start: string;
  /** Each goal with its fixed fields compiled; `at`, `by`, `not_before` and `stay` resolved per member per day. */
  goals: CompiledCohortGoal[];
  /** The goals with their fixed fields: one list for every agenda of the cohort. */
  bases: readonly CompiledGoal[];
  anchors: Map<string, Weighted>;
  params: Partial<Record<keyof typeof PARAM_BOUNDS, ValueDraw>>;
  /** Each anchor's drawn place per member, as an index into its places (-1: not drawn yet). */
  picks: Map<string, Int32Array>;
  /** Each member's group leader index, for cohorts that travel in groups. */
  leaders?: Int32Array;
}

const PARAM_FORMS: Record<keyof typeof PARAM_BOUNDS, Form> = { margin: "duration", walk_speed: "number", speed: "number", learn: "number" };

/**
 * Every cohort's members, expanded from the run seed on demand. Setup draws key
 * `run_seed:<kind>:<cohort seed>:<index>:<key>` and goal draws
 * `run_seed:goal:<cohort seed>:<index>:<goal>:<day>:<key>`, so growing a cohort keeps its first
 * members' draws (prefix stability) and adding a cohort changes no other draw.
 */
export class CohortMembers {
  private readonly cohorts = new Map<string, CohortEntry>();
  private readonly draws = new Map<string, MemberDraws>();
  private readonly seed: string;
  readonly cohortGroups: readonly LinkedGroupSpec[];

  constructor(simfile: Pick<Simfile, "cohorts">, seed: string) {
    this.seed = seed.trim();
    const groups: LinkedGroupSpec[] = [];
    for (const id of Object.keys(simfile.cohorts ?? {}).sort()) {
      const spec = simfile.cohorts![id]!;
      const cohortSeed = spec.seed ?? id;
      const params: CohortEntry["params"] = {};
      for (const name of Object.keys(PARAM_FORMS) as (keyof typeof PARAM_BOUNDS)[]) {
        const value = spec.params[name];
        if (value !== undefined) params[name] = valueDraw(value, PARAM_FORMS[name], PARAM_BOUNDS[name]);
      }
      const entry: CohortEntry = {
        bases: [], id, spec, seed: cohortSeed, start: spec.start ?? Object.keys(spec.anchors)[0]!,
        goals: spec.goals.map((goal, index) => ({
          spec: goal,
          base: compileGoal({ ...goal, at: typeof goal.at === "string" ? goal.at : "", by: undefined, not_before: undefined, stay: undefined }, index),
          ...(typeof goal.at !== "string" && { at: weighted(goal.at) }),
          ...(goal.by !== undefined && { by: valueDraw(goal.by, "clock", DAY) }),
          ...(goal.not_before !== undefined && { notBefore: valueDraw(goal.not_before, "clock", DAY) }),
          ...(goal.stay !== undefined && { stay: valueDraw(goal.stay, "duration", SPAN) })
        })),
        anchors: new Map(Object.entries(spec.anchors).map(([name, places]) => [name, weighted(places)])),
        params, picks: new Map()
      };
      entry.bases = entry.goals.map((goal) => goal.base);
      this.cohorts.set(id, entry);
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
            entry.leaders ??= Int32Array.from({ length: spec.count }, (_, index) => index);
            entry.leaders.fill(cursor, cursor, cursor + size);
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
    const known = this.draws.get(id);
    if (known) return known.cohort;
    const parsed = parseMemberId(id);
    const cohort = parsed && this.cohorts.get(parsed.cohort);
    return cohort && parsed!.index < cohort.spec.count ? cohort.id : undefined;
  }

  private unit(kind: string, key: string, name: string): number {
    return drawUnitForKey(`${this.seed}:${kind}:${key}:${name}`);
  }

  private member(id: string): { cohort: CohortEntry; index: number } | undefined {
    const parsed = parseMemberId(id), cohort = parsed && this.cohorts.get(parsed.cohort);
    return cohort && parsed!.index < cohort.spec.count ? { cohort, index: parsed!.index } : undefined;
  }

  /** The member whose anchors and goal draws a member holds: its group's leader, else itself. */
  private source(cohort: CohortEntry, index: number): number {
    return cohort.leaders ? cohort.leaders[index]! : index;
  }

  /** The place a member's anchor `name` holds, drawn once and kept: its group leader's, if it has one. */
  private anchorOf(cohort: CohortEntry, index: number, name: string): string | undefined {
    const places = cohort.anchors.get(name);
    if (!places) return undefined;
    let picks = cohort.picks.get(name);
    if (!picks) cohort.picks.set(name, picks = new Int32Array(cohort.spec.count).fill(-1));
    const source = this.source(cohort, index);
    if (picks[source]! < 0) picks[source] = pickIndex(places, this.unit("anchor", `${cohort.seed}:${source}`, name));
    return places.places[picks[source]!];
  }

  startAt(cohort: string, index: number): string {
    const entry = this.cohorts.get(cohort)!;
    return this.anchorOf(entry, index, entry.start)!;
  }

  anchorAt(cohort: string, index: number, name: string): string | undefined {
    return this.anchorOf(this.cohorts.get(cohort)!, index, name);
  }

  anchor(id: string, name: string): string | undefined {
    const member = this.member(id);
    return member && this.anchorOf(member.cohort, member.index, name);
  }

  /** Where a member starts, without drawing the rest of its setup. */
  start(id: string): string | undefined {
    const member = this.member(id);
    return member && this.anchorOf(member.cohort, member.index, member.cohort.start);
  }

  /** Read just the fixed place draws without materializing a member's policy parameters. */
  anchorPlaces(id: string, visit: (name: string, place: string) => void): void {
    const member = this.member(id);
    if (!member) return;
    const { cohort, index } = member;
    for (const name of cohort.anchors.keys()) visit(name, this.anchorOf(cohort, index, name)!);
  }

  /** Policy and speed draws stay available without another copy of the anchor table. */
  parameters(id: string): MemberDraws | undefined {
    const known = this.draws.get(id);
    if (known) return known;
    const found = this.member(id);
    if (!found) return undefined;
    const { cohort, index } = found;
    const key = `${cohort.seed}:${index}`;
    const param = (name: keyof typeof PARAM_BOUNDS) => cohort.params[name]?.(() => this.unit("param", key, name));
    const draws = { cohort: cohort.id, index, margin: param("margin"), walkSpeed: param("walk_speed"),
      speed: param("speed"), learn: param("learn") };
    this.draws.set(id, draws);
    return draws;
  }

  /** Materialize the anchor map only for an individual actor. */
  setup(id: string): MemberSetup | undefined {
    const draws = this.parameters(id);
    if (!draws) return undefined;
    const cohort = this.cohorts.get(draws.cohort)!;
    const anchors = new Map<string, string>();
    this.anchorPlaces(id, (name, place) => anchors.set(name, place));
    return { ...draws, id, key: `${cohort.seed}:${draws.index}`, start: anchors.get(cohort.start)!, anchors };
  }

  private goalUnit(cohort: CohortEntry, index: number, goal: number, day: number, name: string): () => number {
    return () => drawUnitForKey(`${this.seed}:goal:${cohort.seed}:${this.source(cohort, index)}:${goal}:${day}:${name}`);
  }

  /** Where member `index` of a cohort holds goal `goal` on `day`, drawing nothing else. */
  goalPlace(cohortId: string, index: number, goal: number, day: number): string {
    const cohort = this.cohorts.get(cohortId)!, { spec, at } = cohort.goals[goal]!;
    if (at) return at.places[pickIndex(at, this.goalUnit(cohort, index, goal, day, "at")())]!;
    return this.anchorOf(cohort, index, spec.at as string) ?? (spec.at as string);
  }

  /** A member's `by` or `not_before` time for goal `goal` on `day`, drawing nothing else. */
  goalTime(cohortId: string, index: number, goal: number, day: number, field: "by" | "not_before"): number | undefined {
    const cohort = this.cohorts.get(cohortId)!, compiled = cohort.goals[goal]!;
    const draw = field === "by" ? compiled.by : compiled.notBefore;
    return draw?.(this.goalUnit(cohort, index, goal, day, field));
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
  agendaLead(member: MemberDraws): number {
    return Math.floor(((member.index * 0.6180339887498949) % 1) * SECONDS_PER_DAY);
  }

  /** A cohort's goals with their fixed fields: the days they repeat on, windows, waypoints. */
  goals(cohort: string): readonly CompiledGoal[] {
    return this.cohorts.get(cohort)?.bases ?? [];
  }

  /** The one day resolver every member's agenda shares. */
  readonly resolveGoal = (goal: CompiledGoal, day: number, member: MemberDraws | undefined): DayGoal => this.goalOn(member!, goal.index, day);

  /** A member's place and times for goal `goal` on `day`: its own anchors, and spreads drawn for that day. */
  goalOn(member: MemberDraws, goal: number, day: number): DayGoal {
    const cohort = this.cohorts.get(member.cohort)!, { stay: drawStay } = cohort.goals[goal]!;
    const at = this.goalPlace(member.cohort, member.index, goal, day);
    const by = this.goalTime(member.cohort, member.index, goal, day, "by");
    const notBefore = this.goalTime(member.cohort, member.index, goal, day, "not_before");
    const stay = drawStay ? drawStay(this.goalUnit(cohort, member.index, goal, day, "stay")) : 0;
    return { at, stay, ...(by !== undefined && { by }), ...(notBefore !== undefined && { notBefore }) };
  }
}
