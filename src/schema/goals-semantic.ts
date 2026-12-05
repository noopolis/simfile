import { parseDurationSeconds } from "../kernel/duration.js";
import type { Simfile } from "./model.js";

/** Senses and affordances each built-in policy kind reads and acts through. */
export const POLICY_NEEDS = {
  "goal-seeker": { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] }
} as const;

const DEFAULT_GIVE_UP_SECONDS = 3600;

/** Cross-record checks for actors, policies and goals. */
export const validateGoals = (simfile: Simfile): void => {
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
    const policy = actor.policy === undefined || actor.policy === "agent" ? undefined : simfile.policies?.[actor.policy];
    if (!policy) continue;
    const granted = actor.grants ?? { senses: [], affordances: [] };
    const needs = POLICY_NEEDS[policy.kind];
    for (const sense of needs.senses)
      if (!granted.senses.includes(sense)) throw new Error(`policy ${actor.policy} reads ${sense}, which actor ${id} is not granted`);
    for (const affordance of needs.affordances)
      if (!granted.affordances.includes(affordance)) throw new Error(`policy ${actor.policy} acts by ${affordance}, which actor ${id} is not granted`);
  }
};
