import { parseRange } from "../kernel/range.js";
import { validateNavigation } from "./navigation.js";
import { admittedEventKinds } from "./event-atoms.js";
import type { Simfile } from "./model.js";
import { validateGoals } from "./goals-semantic.js";
import { validateCohorts } from "./cohorts-semantic.js";
import { validateAccess } from "./access-semantic.js";
import { isEngineActor } from "./access.js";
import { resolveMovementProfile } from "./profiles.js";
import { validateProfilesAndGroups } from "./profiles-semantic.js";
import { actorWalkSpeed, standingNode } from "./walking.js";

type SimfileWhenNode = Simfile["rules"][string]["when"];

const EXPRESSION_IDENTIFIER_PATTERN = /[a-zA-Z_][a-zA-Z0-9_-]*/gu;
const PLACEHOLDER_PATTERN = /\{([a-z][a-z0-9_-]*)\}/gu;
const RESERVED_EXPRESSION_NAMES = new Set(["abs", "ceil", "clamp", "cos", "e", "exp", "floor", "lerp", "log", "max", "min", "mod", "pi", "pow", "sin", "smoothstep", "sqrt", "step", "t", "tick"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringValue = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

const validateWhenNode = (
  node: SimfileWhenNode,
  location: string,
  variableIds: ReadonlySet<string>,
  phaseIds: ReadonlySet<string>,
  eventKinds: ReadonlySet<string>
): void => {
  if (!isRecord(node)) {
    throw new Error(`${location} must be a condition object`);
  }
  if ("all" in node) {
    if (!Array.isArray(node.all)) throw new Error(`${location}.all must be a list`);
    node.all.forEach((child) => validateWhenNode(child, location, variableIds, phaseIds, eventKinds));
    return;
  }
  if ("any" in node) {
    if (!Array.isArray(node.any)) throw new Error(`${location}.any must be a list`);
    node.any.forEach((child) => validateWhenNode(child, location, variableIds, phaseIds, eventKinds));
    return;
  }
  if ("not" in node) {
    validateWhenNode(node.not, location, variableIds, phaseIds, eventKinds);
    return;
  }
  if ("variable" in node) {
    const variableId = stringValue(node.variable);
    if (variableId === undefined || !variableIds.has(variableId)) {
      throw new Error(`${location} references unknown variable ${String(node.variable)}`);
    }
    return;
  }
  if ("phase" in node) {
    const phaseId = stringValue(node.phase);
    if (phaseId === undefined || !phaseIds.has(phaseId)) {
      throw new Error(`${location} references unknown phase ${String(node.phase)}`);
    }
    return;
  }
  if ("event" in node) {
    const eventKind = stringValue(node.event);
    if (eventKind === undefined || !eventKinds.has(eventKind)) {
      throw new Error(`${location} references unknown event ${String(node.event)}. Expected one of ${[...eventKinds].join(", ")}`);
    }
  }
};

const validatePlaceholders = (
  content: string,
  location: string,
  variableIds: ReadonlySet<string>
): void => {
  for (const match of content.matchAll(PLACEHOLDER_PATTERN)) {
    const variableId = match[1];
    if (!variableIds.has(variableId)) {
      throw new Error(`${location} placeholder references unknown variable ${variableId}`);
    }
  }
};

const expressionDependencies = (expression: string): string[] => {
  const dependencies = new Set<string>();
  for (const match of expression.matchAll(EXPRESSION_IDENTIFIER_PATTERN)) {
    const name = match[0];
    const index = match.index ?? 0;
    const previous = expression[index - 1] ?? "";
    if (/[0-9.]/u.test(previous)) {
      continue;
    }
    const suffix = expression.slice(index + name.length).trimStart();
    if (RESERVED_EXPRESSION_NAMES.has(name) || suffix.startsWith("(")) {
      continue;
    }
    dependencies.add(name);
  }
  return [...dependencies];
};

const validateExpressionDependencies = (
  expression: string,
  location: string,
  variableIds: ReadonlySet<string>
): void => {
  expressionDependencies(expression).forEach((dependency) => {
    if (!variableIds.has(dependency)) {
      throw new Error(`${location} references unknown variable ${dependency}`);
    }
  });
};

// Distribution parameters and transition entries may be expressions; a chain's states must fit its variable.
const validateGeneratorDraws = (
  generatorId: string,
  generator: Exclude<Simfile["generators"][string], { kind: "deterministic" }>,
  variableIds: ReadonlySet<string>,
  range: string | undefined
): void => {
  const parameters = generator.kind === "markov" ? generator.transitions.flat()
    : [...(generator.normal ?? []), ...(generator.exponential === undefined ? [] : [generator.exponential])];
  parameters.forEach((parameter) => {
    if (typeof parameter === "string") {
      validateExpressionDependencies(parameter, `generator ${generatorId} ${generator.kind}`, variableIds);
    }
  });
  if (generator.kind === "markov" && range !== undefined) {
    const { min, max } = parseRange(range);
    if (min > 0 || max < generator.transitions.length - 1) {
      throw new Error(`generator ${generatorId} markov states 0..${generator.transitions.length - 1} must fit variable range ${range}`);
    }
  }
};

// A later move may start at a place reached earlier in the session.
function possibleTravel(routes: Simfile["routes"]) {
  const outgoing = new Map<string, string[]>(), incoming = new Map<string, { from: string; id: string }[]>();
  const origins = new Map<string, Set<string>>();
  function edge(from: string, to: string, id: string) {
    const departures = outgoing.get(from) ?? [];
    const arrivals = incoming.get(to) ?? [];
    departures.push(to);
    arrivals.push({ from, id });
    outgoing.set(from, departures);
    incoming.set(to, arrivals);
  }
  for (const [id, route] of Object.entries(routes)) {
    edge(route.from, route.to, id);
    if (route.direction === "bidirectional") edge(route.to, route.from, id);
  }
  return (start: string, to: string, route?: string): boolean => {
    let seen = origins.get(start);
    if (!seen) {
      seen = new Set([start]);
      for (const place of seen) for (const next of outgoing.get(place) ?? []) seen.add(next);
      origins.set(start, seen);
    }
    return (incoming.get(to) ?? []).some(link => (!route || link.id === route) && seen.has(link.from));
  };
}

// Place points must be nodes of the network; a walking speed needs a network to walk on.
const validateWalking = (simfile: Simfile, warnings: string[]): void => {
  const nodes = simfile.navigation?.nodes.length;
  for (const [id, place] of Object.entries(simfile.places)) {
    if (place.at === undefined) continue;
    if (nodes === undefined) throw new Error(`place ${id} has a point but the world has no map or navigation`);
    if (place.at >= nodes) throw new Error(`place ${id} stands at unknown node ${place.at}`);
  }
  const speeds = [simfile.movement?.walk_speed, ...Object.values(simfile.actors ?? {}).map((actor) => actor.walk_speed),
    ...Object.values(simfile.cohorts ?? {}).map((cohort) => cohort.params.walk_speed)];
  if (nodes === undefined && speeds.some((speed) => speed !== undefined))
    throw new Error("walk_speed derives walks from a map or navigation, and the world has neither");
  // An actor the world server seats has no body, so it needs no presence.
  for (const [actor, spec] of Object.entries(simfile.actors ?? {}))
    if (simfile.presence[actor] === undefined && (spec.entity === undefined || isEngineActor(simfile, actor)))
      warnings.push(`actor "${actor}" has no presence`);
};

const canWalkTo = (simfile: Simfile, actor: string, place: string): boolean =>
  (actorWalkSpeed(simfile, actor) !== undefined || resolveMovementProfile(simfile, actor).speed !== undefined)
  && standingNode(simfile, actor, place) !== undefined;

const matchingServicePose = (a: number[], b: number[]): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < .012 && Math.cos(a[3] - b[3]) > .999928;

export const validateSimfileSemantics = (simfile: Simfile): string[] => {
  validateNavigation(simfile);
  validateProfilesAndGroups(simfile);
  const warnings: string[] = [];
  const placeIds = new Set(Object.keys(simfile.places));
  warnings.push(...validateAccess(simfile));
  validateWalking(simfile, warnings);
  warnings.push(...validateGoals(simfile));
  warnings.push(...validateCohorts(simfile));
  const lines = simfile.services ?? {};
  for (const [line, spec] of Object.entries(lines)) {
    const stops = new Set(spec.stops.map(stop => stop.id));
    if (stops.size !== spec.stops.length) throw Error("duplicate stop on service " + line);
    if (spec.terminal && !stops.has(spec.terminal)) throw Error("unknown terminal stop on service " + line);
    if (spec.hours && !stops.has(spec.hours.depot)) throw Error("unknown depot stop on service " + line);
    if (spec.hours && spec.hours.from === spec.hours.to) throw Error("empty service hours on service " + line);
    for (const [i, stop] of spec.stops.entries()) {
      const end = stop.path.at(-1)!, next = spec.stops[(i + 1) % spec.stops.length].path[0];
      if (!matchingServicePose(end.slice(1), next.slice(1))) throw Error("disconnected course at stop " + stop.id + " on service " + line);
    }
  }
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) {
    if (body.service) {
      const start = lines[body.service.line]?.stops.find(stop => stop.id === body.service!.start);
      // A service body starts in the bay of its starting stop, or parked in its own stall.
      const parked = body.stall && matchingServicePose(body.at, body.stall);
      if (!start || (!parked && !matchingServicePose(body.at, start.path[0].slice(1)))) throw Error("invalid starting stop or pose for body " + id);
    }
    if (body.place !== undefined && !placeIds.has(body.place)) throw new Error("body " + id + " references unknown place " + body.place);
  }
  const canTravel = possibleTravel(simfile.routes);
  const variableIds = new Set(Object.keys(simfile.variables));
  const eventKinds = admittedEventKinds(simfile);
  const owned = new Set<string>();
  for (const id of simfile.dynamics?.writes ?? []) {
    if (!variableIds.has(id)) throw new Error(`dynamics.writes references unknown variable ${id}`);
    const spec = simfile.variables[id];
    if (owned.has(id) || spec.measure || spec.derive || spec.fed_by)
      throw new Error(`dynamics.writes requires a unique plain state variable: ${id}`);
    owned.add(id);
  }
  const phaseIds = new Set(Object.keys(simfile.clock.phases));
  const fedVariableIds = new Set(
    Object.entries(simfile.variables)
      .filter(([, variable]) => variable.fed_by !== undefined)
      .map(([variableId]) => variableId)
  );

  // Like a rule move, a goal with no way to its place from the actor's last goal is suspect.
  for (const [actorId, actor] of Object.entries(simfile.actors ?? {})) {
    let from = simfile.presence[actorId];
    for (const [index, goal] of (actor.goals ?? []).entries()) {
      if (from !== undefined && from !== goal.at && !canTravel(from, goal.at) && !canWalkTo(simfile, actorId, goal.at))
        warnings.push(`actor "${actorId}" goal ${index} has no way from ${from} to ${goal.at}`);
      from = goal.at;
    }
  }

  for (const [agentId, placeId] of Object.entries(simfile.presence)) {
    if (!placeIds.has(placeId)) {
      warnings.push(`presence "${agentId}" references unknown place ${placeId}`);
    }
  }

  for (const [routeId, route] of Object.entries(simfile.routes)) {
    if (route.ride && route.clearance) throw Error("route " + routeId + " declares both a ride and private clearance");
    if (route.ride && !("blocked" in route.ride)) {
      const { line, board, alight } = route.ride;
      const stops = lines[line]?.stops;
      if (board === alight || !stops?.some(s => s.id === board) || !stops.some(s => s.id === alight))
        throw Error("unknown or identical service stops on route " + routeId);
      if (!Object.values(simfile.bodies ?? {}).some(b => b.service?.line === line)) throw Error("no circulating body for route " + routeId);
    }
    for (const binding of Object.values(route.clearance ?? {})) {
      if ("body" in binding && simfile.bodies?.[binding.body]?.service) throw Error("private move cannot take a circulating body " + binding.body);
      if ("body" in binding && !Object.hasOwn(simfile.bodies ?? {}, binding.body))
        throw new Error("route " + routeId + " references unknown body " + binding.body);
    }
    if (!placeIds.has(route.from)) {
      warnings.push(`route "${routeId}" from references unknown place ${route.from}`);
    }
    if (!placeIds.has(route.to)) {
      warnings.push(`route "${routeId}" to references unknown place ${route.to}`);
    }
  }

  for (const [variableId, variable] of Object.entries(simfile.variables)) {
    if (variable.derive) {
      validateExpressionDependencies(variable.derive.eq, `variable ${variableId} derive.eq`, variableIds);
    }
  }

  for (const [generatorId, generator] of Object.entries(simfile.generators)) {
    if (!variableIds.has(generator.variable)) {
      throw new Error(`generator ${generatorId} references unknown variable ${generator.variable}`);
    }
    if (owned.has(generator.variable)) throw new Error(`generator ${generatorId} targets dynamics-owned variable ${generator.variable}`);
    if (fedVariableIds.has(generator.variable)) {
      throw new Error(`generator ${generatorId} targets fed variable ${generator.variable}; fed variables have exactly one writer (fed_by)`);
    }
    if (generator.when) {
      validateWhenNode(generator.when, `generator ${generatorId} when`, variableIds, phaseIds, eventKinds);
    }
    if (generator.kind === "deterministic") {
      if (generator.delta_eq) {
        validateExpressionDependencies(generator.delta_eq, `generator ${generatorId} delta_eq`, variableIds);
      }
      if (generator.set_eq) {
        validateExpressionDependencies(generator.set_eq, `generator ${generatorId} set_eq`, variableIds);
      }
    } else {
      validateGeneratorDraws(generatorId, generator, variableIds, simfile.variables[generator.variable]?.range);
    }
  }

  for (const [ruleId, rule] of Object.entries(simfile.rules)) {
    validateWhenNode(rule.when, `rule ${ruleId} when`, variableIds, phaseIds, eventKinds);
    for (const action of rule.do) {
      if (action.action === "move") {
        if (action.route) {
          const route = simfile.routes[action.route];
          if (!route || !(route.to === action.to || (route.direction === "bidirectional" && route.from === action.to))) {
            throw new Error(`rule ${ruleId} cannot reach ${action.to} on route ${action.route}`);
          }
        }
        for (const rider of [action.agent, ...(action.with ?? [])]) {
          const from = simfile.presence[rider];
          if (from === undefined) {
            warnings.push(`rule "${ruleId}" action move references unknown agent ${rider}`);
          } else if (placeIds.has(from) && placeIds.has(action.to) && !canTravel(from, action.to, action.route)
            && (action.route !== undefined || !canWalkTo(simfile, rider, action.to))) {
            warnings.push(`rule "${ruleId}" action move has no route from ${from} to ${action.to}`);
          }
        }
        if (!placeIds.has(action.to)) {
          warnings.push(`rule "${ruleId}" action move references unknown place ${action.to}`);
        }
      }
      if ((action.action === "variable:set" || action.action === "variable:delta")
        && !variableIds.has(action.variable)) {
        throw new Error(`rule ${ruleId} action ${action.action} references unknown variable ${action.variable}`);
      }
      if ((action.action === "variable:set" || action.action === "variable:delta")
        && fedVariableIds.has(action.variable)) {
        throw new Error(`rule ${ruleId} action ${action.action} targets fed variable ${action.variable}; fed variables have exactly one writer (fed_by)`);
      }
      if ("variable" in action && owned.has(action.variable))
        throw new Error(`rule ${ruleId} targets dynamics-owned variable ${action.variable}`);
      if ("content" in action) {
        validatePlaceholders(action.content, `rule ${ruleId} action ${action.action}`, variableIds);
      }
    }
  }

  for (const [probeId, probe] of Object.entries(simfile.probes)) {
    validateWhenNode(probe.when, `probe ${probeId} when`, variableIds, phaseIds, eventKinds);
    if (probe.after) {
      validateWhenNode(probe.after, `probe ${probeId} after`, variableIds, phaseIds, eventKinds);
    }
  }

  return warnings;
};
