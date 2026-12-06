import { parseDurationSeconds } from "../kernel/duration.js";
import { holderGrants, isEngineActor } from "./access.js";
import { INSTRUMENT_SENSE_PREFIX, throughPlace, type GoalSeekerPolicy } from "./goals.js";
import type { Simfile } from "./model.js";

/** Senses and affordances a built-in policy reads and acts through: a planner's estimate also reads its planner. */
export const policyNeeds = (policy: GoalSeekerPolicy): { senses: string[]; affordances: string[] } => ({
  senses: ["sense:agenda", "sense:here", ...(policy.planner === undefined ? [] : [`${INSTRUMENT_SENSE_PREFIX}${policy.planner}`])],
  affordances: ["affordance:go"]
});

const DEFAULT_GIVE_UP_SECONDS = 3600;

/** The modes ways in this world can have: `walk`, every movement profile id, and every service's and route's declared mode. */
const worldModes = (simfile: Simfile): Set<string> => new Set(["walk",
  ...Object.keys(simfile.movement_profiles ?? {}),
  ...Object.values(simfile.services ?? {}).map((service) => service.mode),
  ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])]);

/** Cross-record checks for actors, policies and goals; returns warnings. */
export const validateGoals = (simfile: Simfile): string[] => {
  const warnings: string[] = [];
  // In a world whose actors act by go, `walk` is the derived walk's way id. Older worlds keep their routes.
  const going = Object.keys(simfile.actors ?? {}).some((id) => isEngineActor(simfile, id));
  if (going && Object.hasOwn(simfile.routes, "walk"))
    throw new Error("route id walk is reserved for the walk derived from the map in a world with policies; give the route another id");
  const modes = worldModes(simfile);
  for (const [id, policy] of Object.entries(simfile.policies ?? {}))
    if (policy.planner !== undefined && !simfile.instruments?.[policy.planner])
      throw new Error(`policy ${id} asks unknown planner ${policy.planner}`);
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
    if (actor.policy !== undefined && !isEngineActor(simfile, id) && (actor.goals || actor.entity === undefined))
      throw new Error(`actor ${id} has a policy but no presence to start from`);
    const granted = holderGrants(simfile, actor);
    for (const sense of granted.senses)
      if (sense.startsWith(INSTRUMENT_SENSE_PREFIX) && !simfile.instruments?.[sense.slice(INSTRUMENT_SENSE_PREFIX.length)])
        throw new Error(`actor ${id} is granted ${sense}, but no instrument ${sense.slice(INSTRUMENT_SENSE_PREFIX.length)} is declared`);
    for (const [index, goal] of (actor.goals ?? []).entries()) {
      if (!Object.hasOwn(simfile.places, goal.at)) throw new Error(`actor ${id} goal ${index} names unknown place ${goal.at}`);
      for (const place of (goal.through ?? []).map(throughPlace))
        if (!Object.hasOwn(simfile.places, place)) throw new Error(`actor ${id} goal ${index} passes unknown place ${place}`);
      const late = goal.late === undefined ? 0 : parseDurationSeconds(goal.late);
      const giveUp = goal.give_up === undefined ? DEFAULT_GIVE_UP_SECONDS : parseDurationSeconds(goal.give_up);
      if (giveUp < late) throw new Error(`actor ${id} goal ${index} gives up before it counts as late; give_up must be at least late`);
    }
    if (actor.policy === "agent" && actor.goals && !granted.affordances.includes("affordance:go"))
      warnings.push(`actor "${id}" is an agent with goals but is not granted affordance:go, so it can never act on them`);
    const policy = actor.policy === undefined || actor.policy === "agent" ? undefined : simfile.policies?.[actor.policy];
    if (!policy) continue;
    const needs = policyNeeds(policy);
    for (const sense of needs.senses)
      if (!(granted.senses as readonly string[]).includes(sense)) throw new Error(`policy ${actor.policy} reads ${sense}, which actor ${id} is not granted`);
    for (const affordance of needs.affordances)
      if (!(granted.affordances as readonly string[]).includes(affordance)) throw new Error(`policy ${actor.policy} acts by ${affordance}, which actor ${id} is not granted`);
  }
  return warnings;
};
