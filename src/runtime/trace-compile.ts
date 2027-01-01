import { parseRange } from "../kernel/range.js";
import type { Simfile, SimfileGenerator, SimfileRule, SimfileRuleAction, SimfileVariable } from "../schema/model.js";
import { placeRestAllowed, resolveMovementProfile, type ResolvedMovementProfile } from "../schema/profiles.js";
import type { TransitState } from "./types.js";
import type { RideBinding, RouteClearance, ServiceSpec } from "../schema/movement.js";
import { ClearanceWorld } from "./clearance-world.js";
import { parseClockSpec } from "./clock.js";
import { createDerivedWalking, walksWithoutRoutes, type DerivedWalking, type WalkMark } from "./derived-walk.js";
import type { ThroughEntry } from "../schema/goals.js";
import { DERIVED_WALK, type TravelOption } from "./goal-types.js";
import { conditionVariableIds, ConditionEvaluator, type ConditionNode } from "./condition.js";
import { compileExpression, type CompiledExpression } from "./expression.js";
import { compileGeneratorDraw, type GeneratorDraw } from "./generator-draws.js";
import { planDirectProfileSwitches, type ProfileRestTracker } from "./profile-rest.js";
import { rideStopsOf, type RideStops } from "./ride-acts.js";

interface RangeSpec {
  min: number;
  max: number;
}

interface VariableSpec {
  id: string;
  initial: number;
  range: RangeSpec;
  spec: SimfileVariable;
}

interface DerivedSpec {
  expression: CompiledExpression;
}

export interface GeneratorRuntime {
  id: string;
  target: string;
  range: RangeSpec;
  mode: "set" | "delta" | "draw";
  when?: { node: ConditionNode; evaluator: ConditionEvaluator };
  delta?: number;
  deltaExpr?: CompiledExpression;
  setExpr?: CompiledExpression;
  draw?: GeneratorDraw;
}

export interface RuleRuntime {
  id: string;
  spec: SimfileRule;
  when: { node: ConditionNode; evaluator: ConditionEvaluator };
  fireMode: "once" | "per_crossing";
  previousMatch: boolean;
  hasFired: boolean;
  /** Every variable id this rule's own `when:` condition references (`conditionVariableIds`) — `[]` for a rule gated on a phase/event condition instead. Threaded onto this rule's `rule.fired` event and every world-effect event it emits, so the viewer can attribute them to that variable's storyline. */
  variableIds: string[];
}

export interface TravelRoute {
  id: string;
  ticks: number;
  mode?: string;
  profile?: string;
  clearance?: Record<string, RouteClearance>;
  ride?: RideBinding;
  walk?: Simfile["routes"][string]["walk"];
  reverse?: boolean;
  /** The waypoints a derived walk passes, with the progress at which it passes each. */
  through?: WalkMark[];
  /** Companions in a party that lack a valid route or rest permission and split out if linked. */
  excluded?: readonly string[];
  /** Previous profile id when this travel starts with a mid-trip profile switch at origin. */
  switchFrom?: string;
  /** Transfer place id when this travel is leg 1 of a 2-leg profile switch. */
  transferTo?: string;
}

/**
 * Picks how a party travels between places: the route named on the move, else a declared
 * route for the pair, else (with no route named) a walk derived from the network.
 */
export type TravelResolver = (riders: readonly string[], from: string, to: string, route?: string) => TravelRoute | undefined;

/**
 * The ways a party can take between two places, declared routes in id order, then a derived
 * walk. With waypoints, only the walk derived through them.
 */
export type TravelOptions = (riders: readonly string[], from: string, to: string, through?: readonly ThroughEntry[], declaredOnly?: boolean) => { option: TravelOption; travel: TravelRoute }[];

export interface CompiledTraceRuntime {
  clearance?: ClearanceWorld;
  initialPresence: Record<string, string>;
  /** Fallback mutable transit state for callers of the live per-tick seam. */
  transit: Map<string, TransitState>;
  /** The selected route and duration for a directional move. */
  travelRoutes: Map<string, TravelRoute>;
  /** Declared routes first, then derived walks. */
  travel: TravelResolver;
  travelOptions: TravelOptions;
  /** Walks derived from the map, when the world walks without routes. */
  derived?: DerivedWalking;
  initialState: Record<string, number>;
  placeIds: string[];
  services: Record<string, ServiceSpec>;
  /** The stops each place boards and alights its lines at, for board and leave acts. */
  rides: RideStops;
  ranges: Map<string, RangeSpec>;
  derivedOrder: string[];
  derivedExpressions: Map<string, DerivedSpec>;
  generators: GeneratorRuntime[];
  rules: RuleRuntime[];
  /** Declared `fed_by` writer per fed variable id (world.act authorization). */
  variableFedBy: Map<string, string>;
  /** Declared scope per variable id (world.act envelope scope). */
  variableScopes: Map<string, string>;
}

export const routeKey = (from: string, to: string, route = ""): string => [from, to, route].join("\u0000");

export const parseVariableSpecs = (
  simfile: Simfile,
): Map<string, VariableSpec> => {
  const variables = new Map<string, VariableSpec>();
  for (const [id, spec] of Object.entries(simfile.variables)) {
    const range = parseRange(spec.range);
    const initial = spec.initial ?? 0;
    const rawInitial = Number.isFinite(initial) ? initial : 0;
    variables.set(id, { id, initial: rawInitial, range, spec });
  }

  return variables;
};

const compileWhen = (node: unknown): { node: ConditionNode; evaluator: ConditionEvaluator } => ({
  node: node as ConditionNode,
  evaluator: new ConditionEvaluator()
});

const compareIds = (left: string, right: string): number => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

const compileGenerator = (
  generatorId: string,
  generator: SimfileGenerator,
  ranges: Map<string, RangeSpec>
): GeneratorRuntime => {
  const range = ranges.get(generator.variable);
  if (!range) {
    throw new Error(`generator ${generatorId} references unknown variable ${generator.variable}`);
  }

  if (generator.kind !== "deterministic") {
    return {
      id: generatorId,
      target: generator.variable,
      range,
      mode: "draw",
      draw: compileGeneratorDraw(generator),
      when: generator.when ? compileWhen(generator.when) : undefined
    };
  }

  if (generator.delta !== undefined) {
    return {
      id: generatorId,
      target: generator.variable,
      range,
      mode: "delta",
      delta: generator.delta,
      when: generator.when ? compileWhen(generator.when) : undefined
    };
  }

  if (generator.delta_eq !== undefined) {
    return {
      id: generatorId,
      target: generator.variable,
      range,
      mode: "delta",
      deltaExpr: compileExpression(generator.delta_eq),
      when: generator.when ? compileWhen(generator.when) : undefined
    };
  }

  return {
    id: generatorId,
    target: generator.variable,
    range,
    mode: "set",
    setExpr: compileExpression(generator.set_eq ?? "0"),
    when: generator.when ? compileWhen(generator.when) : undefined
  };
};

export const parseDerivedSpecs = (
  variables: ReadonlyMap<string, VariableSpec>
): { order: string[]; specs: Map<string, DerivedSpec> } => {
  const specs = new Map<string, DerivedSpec>();

  for (const [id, variable] of variables.entries()) {
    if (variable.spec.derive === undefined) {
      continue;
    }
    specs.set(id, { expression: compileExpression(variable.spec.derive.eq) });
  }

  const order: string[] = [];
  const seen = new Set<string>();
  const stack = new Set<string>();

  const visit = (variableId: string): void => {
    if (seen.has(variableId)) {
      return;
    }
    if (stack.has(variableId)) {
      throw new Error(`derived variable cycle at ${variableId}`);
    }
    stack.add(variableId);
    const spec = specs.get(variableId);
    if (spec) {
      for (const dependency of spec.expression.dependencies) {
        if (specs.has(dependency)) {
          visit(dependency);
        }
      }
    }
    stack.delete(variableId);
    seen.add(variableId);
    order.push(variableId);
  };

  for (const variableId of specs.keys()) {
    visit(variableId);
  }

  return { order, specs };
};

export const compileGenerators = (
  simfile: Simfile,
  ranges: Map<string, RangeSpec>
): GeneratorRuntime[] => {
  return Object.entries(simfile.generators)
    .sort(([left], [right]) => compareIds(left, right))
    .map(([generatorId, generator]) =>
      compileGenerator(generatorId, generator, ranges)
    );
};

export const compileRules = (simfile: Simfile): RuleRuntime[] => {
  return Object.entries(simfile.rules)
    .sort(([left], [right]) => compareIds(left, right))
    .map(([ruleId, rule]) => ({
      id: ruleId,
      spec: rule,
      when: compileWhen(rule.when),
      fireMode: rule.fire,
      previousMatch: false,
      hasFired: false,
      variableIds: conditionVariableIds(rule.when as ConditionNode)
    }));
};

/**
 * Prepares a run. `speedOf` answers each walker's speed where the source alone cannot: a cohort
 * member's is drawn from the run seed.
 */
export const compileRuntime = (
  simfile: Simfile,
  speedOf?: (rider: string) => number | undefined,
  profileOf: (rider: string) => ResolvedMovementProfile = (rider) => resolveMovementProfile(simfile, rider),
  restTracker?: ProfileRestTracker,
  wasmCore = false
): CompiledTraceRuntime => {
  const variables = parseVariableSpecs(simfile);

  const initialState: Record<string, number> = {};
  const ranges = new Map<string, RangeSpec>();
  const variableFedBy = new Map<string, string>();
  const variableScopes = new Map<string, string>();
  for (const [id, spec] of variables.entries()) {
    initialState[id] = spec.initial;
    ranges.set(id, spec.range);
    variableScopes.set(id, spec.spec.scope);
    if (spec.spec.fed_by !== undefined) {
      variableFedBy.set(id, spec.spec.fed_by);
    }
  }

  const { order, specs: derivedExpressions } = parseDerivedSpecs(variables);
  const travelRoutes = new Map<string, TravelRoute>();
  const optionsByPair = new Map<string, TravelRoute[]>();
  for (const [id, route] of Object.entries(simfile.routes).sort(([left], [right]) => compareIds(left, right))) {
    const index = (from: string, to: string, reverse = false) => {
      const travel: TravelRoute = { id, ticks: route.travel_ticks, mode: route.mode ?? (route.ride && "line" in route.ride ? simfile.services?.[route.ride.line]?.mode : undefined),
        ...(route.ride && { ride: route.ride, reverse }),
        ...(route.walk && { walk: route.walk, reverse }),
        ...(route.clearance && { clearance: route.clearance, reverse }) };
      travelRoutes.set(routeKey(from, to, id), travel);
      const byStops = routeKey(from, to);
      if (!travelRoutes.has(byStops)) travelRoutes.set(byStops, travel);
      if ((travel.walk && "blocked" in travel.walk) || (travel.ride && "blocked" in travel.ride)) return;
      const options = optionsByPair.get(byStops);
      if (!options) optionsByPair.set(byStops, [travel]);
      // A bidirectional route from a place to itself is listed once, with its reverse binding.
      else if (options.at(-1)?.id === id) options[options.length - 1] = travel;
      else options.push(travel);
    };
    index(route.from, route.to);
    if (route.direction === "bidirectional") index(route.to, route.from, true);
  }
  // A world that declares no walking speed or movement profiles walks only its declared routes, exactly as before.
  const walks = walksWithoutRoutes(simfile);
  const derived = walks ? createDerivedWalking(simfile, parseClockSpec(simfile.clock).simPerTickSeconds, speedOf, profileOf) : undefined;
  const derivedMeta = (riders: readonly string[]) => {
    const profileId = riders[0] ? profileOf(riders[0]!).id : undefined;
    return profileId !== undefined ? { mode: profileId, profile: profileId } : {};
  };
  const restExcluded = (riders: readonly string[], to: string): string[] | undefined => {
    if (riders.length === 0) return [];
    const classes = simfile.places[to]?.classes;
    if (!placeRestAllowed(classes, profileOf(riders[0]!).restClasses)) return undefined;
    return riders.slice(1).filter((rider) => !placeRestAllowed(classes, profileOf(rider).restClasses));
  };
  const travel: TravelResolver = (riders, from, to, route) => {
    const declared = travelRoutes.get(routeKey(from, to, route));
    if (declared) {
      const excluded = restExcluded(riders, to);
      if (excluded === undefined) return undefined;
      return excluded.length > 0 ? { ...declared, excluded } : declared;
    }
    if (route !== undefined || !derived) return undefined;
    const walk = derived(riders, from, to);
    return walk && { id: "", ticks: walk.ticks, walk: walk.walk, ...(walk.excluded && { excluded: walk.excluded }), ...derivedMeta(riders) };
  };
  // The graph already shares paths by profile and stops. A separate cache keyed
  // by a single rider's name duplicates those paths across a large crowd.
  const optionWalk = (riders: readonly string[], from: string, to: string, through?: readonly ThroughEntry[]) => {
    if (!derived || !speedOf || !simfile.navigation?.flow_groups || restTracker || riders.length !== 1)
      return derived?.(riders, from, to, through);
    const rider = riders[0]!, profile = profileOf(rider);
    const speed = speedOf(rider) ?? profile.speed;
    return speed === undefined ? undefined : derived.forProfile(rider, profile, speed, from, to, through);
  };
  const travelOptions: TravelOptions = (riders, from, to, through, declaredOnly) => {
    if (declaredOnly && through?.length) return [];
    const meta = derivedMeta(riders);
    if (through && through.length > 0) {
      const walk = optionWalk(riders, from, to, through);
      return walk ? [{ option: { key: DERIVED_WALK, mode: meta.mode ?? "walk", ticks: walk.ticks },
        travel: { id: DERIVED_WALK, ticks: walk.ticks, walk: walk.walk, through: walk.through!, ...(walk.excluded && { excluded: walk.excluded }), ...meta } }] : [];
    }
    const excluded = restExcluded(riders, to);
    const options = excluded === undefined ? [] : (optionsByPair.get(routeKey(from, to)) ?? []).map((declared) => ({
      option: { key: declared.id, mode: declared.mode ?? (declared.walk ? "walk" : "route"), ticks: declared.ticks },
      travel: excluded.length > 0 ? { ...declared, excluded } : declared
    }));
    if (declaredOnly) return options;
    const walk = optionWalk(riders, from, to);
    const direct = walk ? [...options, { option: { key: DERIVED_WALK, mode: meta.mode ?? "walk", ticks: walk.ticks },
      travel: { id: DERIVED_WALK, ticks: walk.ticks, walk: walk.walk, ...(walk.excluded && { excluded: walk.excluded }), ...meta } }] : options;
    if (!restTracker || !derived || riders.length === 0) return direct;
    const leaderProfile = profileOf(riders[0]!);
    const leaderSpeed = speedOf?.(riders[0]!) ?? leaderProfile.speed;
    return [...direct, ...planDirectProfileSwitches(simfile, restTracker, derived, riders, from, to, leaderProfile, leaderSpeed)];
  };
  return {
    initialPresence: { ...simfile.presence },
    ...((simfile.bodies || simfile.navigation) && { clearance: new ClearanceWorld(simfile.bodies ?? {}, simfile.services, simfile.navigation, simfile.movement_profiles, profileOf, wasmCore) }),
    transit: new Map(),
    travelRoutes,
    travel,
    travelOptions,
    ...(derived && { derived }),
    initialState,
    placeIds: Object.keys(simfile.places).sort(compareIds),
    services: simfile.services ?? {},
    rides: rideStopsOf(simfile),
    ranges,
    derivedOrder: order,
    derivedExpressions,
    generators: compileGenerators(simfile, ranges),
    rules: compileRules(simfile),
    variableFedBy,
    variableScopes
  };
};

export const variableTargetFromActions = (actions: readonly SimfileRuleAction[]): string => {
  for (const action of actions) {
    if ("to" in action) {
      return action.to;
    }
  }
  return "global";
};
