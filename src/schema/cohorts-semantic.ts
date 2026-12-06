import { parseDurationSeconds } from "../kernel/duration.js";
import { parseMemberId, type WeightedPlaces } from "./cohorts.js";
import { holderGrants } from "./access.js";
import { MEMBER_EVENT_KINDS, reactiveEventAtoms } from "./event-atoms.js";
import { INSTRUMENT_SENSE_PREFIX, throughPlace } from "./goals.js";
import { policyNeeds } from "./goals-semantic.js";
import type { Simfile } from "./model.js";

const DEFAULT_GIVE_UP_SECONDS = 3600;

const placesOf = (places: WeightedPlaces): string[] => Array.isArray(places) ? places : Object.keys(places);

/** Cross-record checks for cohorts; returns warnings. */
export const validateCohorts = (simfile: Simfile): string[] => {
  const cohorts = Object.entries(simfile.cohorts ?? {});
  if (cohorts.length === 0) return [];
  const known = (place: string) => Object.hasOwn(simfile.places, place);
  for (const id of Object.keys(simfile.presence)) {
    const member = parseMemberId(id);
    if (member && simfile.cohorts?.[member.cohort]) throw new Error(`presence ${id} has the form of a member id of cohort ${member.cohort}; give it another id`);
  }
  // Members move only by their own policy: a rule moves named people.
  for (const [rule, spec] of Object.entries(simfile.rules))
    for (const action of spec.do)
      if (action.action === "move")
        for (const agent of [action.agent, ...(action.with ?? [])])
          if (simfile.cohorts?.[parseMemberId(agent)?.cohort ?? ""]) throw new Error(`rule ${rule} moves ${agent}, a cohort member; members move only by their policy`);
  const seeds = new Map<string, string>();
  for (const [id, cohort] of cohorts) {
    const seed = cohort.seed ?? id;
    if (seeds.has(seed)) throw new Error(`cohorts ${seeds.get(seed)} and ${id} share the draw streams ${seed}; give one its own seed`);
    seeds.set(seed, id);
    const policy = cohort.policy === "agent" ? undefined : simfile.policies?.[cohort.policy];
    if (!policy) throw new Error(`cohort ${id} uses ${cohort.policy === "agent" ? "the agent policy; a cohort's members run a mechanical policy" : `unknown policy ${cohort.policy}`}`);
    const needs = policyNeeds(policy);
    const granted = holderGrants(simfile, cohort);
    for (const sense of granted.senses)
      if (sense.startsWith(INSTRUMENT_SENSE_PREFIX) && !simfile.instruments?.[sense.slice(INSTRUMENT_SENSE_PREFIX.length)])
        throw new Error(`cohort ${id} is granted ${sense}, but no instrument ${sense.slice(INSTRUMENT_SENSE_PREFIX.length)} is declared`);
    for (const sense of needs.senses)
      if (!granted.senses.includes(sense)) throw new Error(`policy ${cohort.policy} reads ${sense}, which cohort ${id} is not granted`);
    for (const affordance of needs.affordances)
      if (!granted.affordances.includes(affordance)) throw new Error(`policy ${cohort.policy} acts by ${affordance}, which cohort ${id} is not granted`);
    for (const [anchor, places] of Object.entries(cohort.anchors)) {
      if (known(anchor)) throw new Error(`cohort ${id} anchor ${anchor} has the id of a place; give the anchor another name`);
      for (const place of placesOf(places)) if (!known(place)) throw new Error(`cohort ${id} anchor ${anchor} names unknown place ${place}`);
    }
    if (cohort.start !== undefined && !Object.hasOwn(cohort.anchors, cohort.start)) throw new Error(`cohort ${id} starts at unknown anchor ${cohort.start}`);
    for (const [index, goal] of cohort.goals.entries()) {
      const at = typeof goal.at === "string" ? [goal.at] : Object.keys(goal.at);
      for (const place of at)
        if (!known(place) && !(typeof goal.at === "string" && Object.hasOwn(cohort.anchors, place)))
          throw new Error(`cohort ${id} goal ${index} names ${place}, which is neither a place nor one of its anchors`);
      for (const place of (goal.through ?? []).map(throughPlace))
        if (!known(place)) throw new Error(`cohort ${id} goal ${index} passes unknown place ${place}`);
      const late = goal.late === undefined ? 0 : parseDurationSeconds(goal.late);
      const giveUp = goal.give_up === undefined ? DEFAULT_GIVE_UP_SECONDS : parseDurationSeconds(goal.give_up);
      if (giveUp < late) throw new Error(`cohort ${id} goal ${index} gives up before it counts as late; give_up must be at least late`);
    }
  }
  if (Object.hasOwn(simfile.routes, "walk"))
    throw new Error("route id walk is reserved for the walk derived from the map in a world with policies; give the route another id");
  const warnings: string[] = [];
  // An atom that can match any member's travel puts every crowd trip in the world stream.
  for (const atom of reactiveEventAtoms(simfile))
    if (MEMBER_EVENT_KINDS.has(atom.event) && atom.actor === undefined && atom.target === undefined && atom.scope === undefined)
      warnings.push(`event: ${atom.event} has no actor, target or scope, so every crowd trip is recorded in the world stream`);
  return warnings;
};
