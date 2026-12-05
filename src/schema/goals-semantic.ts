import { parseDurationSeconds } from "../kernel/duration.js";
import type { Simfile } from "./model.js";

/** Senses and affordances each built-in policy kind reads and acts through. */
export const POLICY_NEEDS = {
  goal_seeker: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] }
} as const;

const DEFAULT_GIVE_UP_SECONDS = 3600;

/** The modes ways in this world can have: `walk`, and every service's and route's declared mode. */
const worldModes = (simfile: Simfile): Set<string> => new Set(["walk",
  ...Object.values(simfile.services ?? {}).map((service) => service.mode),
  ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])]);

/** Cross-record checks for actors, policies and goals; returns warnings. */
export const validateGoals = (simfile: Simfile): string[] => {
  const warnings: string[] = [];
  // In a world whose actors act by go, `walk` is the derived walk's way id. Older worlds keep their routes.
  const going = Object.values(simfile.actors ?? {}).some((actor) => actor.policy !== undefined);
  if (going && Object.hasOwn(simfile.routes, "walk"))
    throw new Error("route id walk is reserved for the walk derived from the map in a world with policies; give the route another id");
  const modes = worldModes(simfile);
  for (const [id, policy] of Object.entries(simfile.policies ?? {})) {
    const listed = Object.entries(policy.modes ?? {});
    for (const [mode] of listed)
      if (!modes.has(mode)) throw new Error(`policy ${id} prefers unknown mode ${mode}; this world's modes are ${[...modes].sort().join(", ")}`);
    if (listed.length > 0 && [...modes].every((mode) => (policy.modes?.[mode] ?? 1) === 0))
      throw new Error(`policy ${id} gives every mode a preference of 0, so it can never travel`);
  }
  for (const [id, actor] of Object.entries(simfile.actors ?? {})) {
    if (actor.policy !== undefined && actor.policy !== "agent" && !simfile.policies?.[actor.policy])
      throw new Error(`actor ${id} uses unknown policy ${actor.policy}`);
    if (actor.goals && actor.policy === undefined) throw new Error(`actor ${id} holds goals but has no policy`);
    if (actor.policy !== undefined && simfile.presence[id] === undefined)
      throw new Error(`actor ${id} has a policy but no presence to start from`);
    for (const [index, goal] of (actor.goals ?? []).entries()) {
      if (!Object.hasOwn(simfile.places, goal.at)) throw new Error(`actor ${id} goal ${index} names unknown place ${goal.at}`);
      const late = goal.late === undefined ? 0 : parseDurationSeconds(goal.late);
      const giveUp = goal.give_up === undefined ? DEFAULT_GIVE_UP_SECONDS : parseDurationSeconds(goal.give_up);
      if (giveUp < late) throw new Error(`actor ${id} goal ${index} gives up before it counts as late; give_up must be at least late`);
    }
    if (actor.policy === "agent" && actor.goals && !actor.grants?.affordances.includes("affordance:go"))
      warnings.push(`actor "${id}" is an agent with goals but is not granted affordance:go, so it can never act on them`);
    const policy = actor.policy === undefined || actor.policy === "agent" ? undefined : simfile.policies?.[actor.policy];
    if (!policy) continue;
    const granted = actor.grants ?? { senses: [], affordances: [] };
    const needs = POLICY_NEEDS[policy.kind];
    for (const sense of needs.senses)
      if (!granted.senses.includes(sense)) throw new Error(`policy ${actor.policy} reads ${sense}, which actor ${id} is not granted`);
    for (const affordance of needs.affordances)
      if (!granted.affordances.includes(affordance)) throw new Error(`policy ${actor.policy} acts by ${affordance}, which actor ${id} is not granted`);
  }
  return warnings;
};
