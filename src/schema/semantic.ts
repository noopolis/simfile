import { simfileEventKinds, type Simfile } from "./model.js";

type SimfileWhenNode = Simfile["rules"][string]["when"];

const EXPRESSION_IDENTIFIER_PATTERN = /[a-zA-Z_][a-zA-Z0-9_-]*/gu;
const PLACEHOLDER_PATTERN = /\{([a-z][a-z0-9_-]*)\}/gu;
const RESERVED_EXPRESSION_NAMES = new Set(["abs", "ceil", "clamp", "cos", "e", "exp", "floor", "lerp", "log", "max", "min", "mod", "pi", "pow", "sin", "smoothstep", "sqrt", "step", "t", "tick"]);
const SIMFILE_EVENT_KIND_SET = new Set<string>(simfileEventKinds);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringValue = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

const validateWhenNode = (
  node: SimfileWhenNode,
  location: string,
  variableIds: ReadonlySet<string>,
  phaseIds: ReadonlySet<string>
): void => {
  if (!isRecord(node)) {
    throw new Error(`${location} must be a condition object`);
  }
  if ("all" in node) {
    if (!Array.isArray(node.all)) throw new Error(`${location}.all must be a list`);
    node.all.forEach((child) => validateWhenNode(child, location, variableIds, phaseIds));
    return;
  }
  if ("any" in node) {
    if (!Array.isArray(node.any)) throw new Error(`${location}.any must be a list`);
    node.any.forEach((child) => validateWhenNode(child, location, variableIds, phaseIds));
    return;
  }
  if ("not" in node) {
    validateWhenNode(node.not, location, variableIds, phaseIds);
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
    if (eventKind === undefined || !SIMFILE_EVENT_KIND_SET.has(eventKind)) {
      throw new Error(`${location} references unknown event ${String(node.event)}`);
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

export const validateSimfileSemantics = (simfile: Simfile): string[] => {
  const warnings: string[] = [];
  const placeIds = new Set(Object.keys(simfile.places));
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) {
    if (!placeIds.has(body.place)) throw new Error("body " + id + " references unknown place " + body.place);
  }
  const canTravel = possibleTravel(simfile.routes);
  const variableIds = new Set(Object.keys(simfile.variables));
  const phaseIds = new Set(Object.keys(simfile.clock.phases));
  const fedVariableIds = new Set(
    Object.entries(simfile.variables)
      .filter(([, variable]) => variable.fed_by !== undefined)
      .map(([variableId]) => variableId)
  );

  for (const [agentId, placeId] of Object.entries(simfile.presence)) {
    if (!placeIds.has(placeId)) {
      warnings.push(`presence "${agentId}" references unknown place ${placeId}`);
    }
  }

  for (const [routeId, route] of Object.entries(simfile.routes)) {
    for (const binding of Object.values(route.clearance ?? {})) {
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
    if (fedVariableIds.has(generator.variable)) {
      throw new Error(`generator ${generatorId} targets fed variable ${generator.variable}; fed variables have exactly one writer (fed_by)`);
    }
    if (generator.when) {
      validateWhenNode(generator.when, `generator ${generatorId} when`, variableIds, phaseIds);
    }
    if (generator.kind === "deterministic") {
      if (generator.delta_eq) {
        validateExpressionDependencies(generator.delta_eq, `generator ${generatorId} delta_eq`, variableIds);
      }
      if (generator.set_eq) {
        validateExpressionDependencies(generator.set_eq, `generator ${generatorId} set_eq`, variableIds);
      }
    }
  }

  for (const [ruleId, rule] of Object.entries(simfile.rules)) {
    validateWhenNode(rule.when, `rule ${ruleId} when`, variableIds, phaseIds);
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
          } else if (placeIds.has(from) && placeIds.has(action.to) && !canTravel(from, action.to, action.route)) {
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
      if ("content" in action) {
        validatePlaceholders(action.content, `rule ${ruleId} action ${action.action}`, variableIds);
      }
    }
  }

  for (const [probeId, probe] of Object.entries(simfile.probes)) {
    validateWhenNode(probe.when, `probe ${probeId} when`, variableIds, phaseIds);
    if (probe.after) {
      validateWhenNode(probe.after, `probe ${probeId} after`, variableIds, phaseIds);
    }
  }

  return warnings;
};
