import { holderGrants, isEngineReference, type AccessHolder } from "./access.js";
import type { Simfile } from "./model.js";

/**
 * Cross-record checks for the one permission place: every `access` name is declared, a
 * world-surface reference is held only by an actor the world server seats (one with an
 * `entity`), and an entity needs a world to be seated in.
 */
export const validateAccess = (simfile: Simfile): void => {
  const known = (holder: string, spec: AccessHolder) => {
    if (spec.access !== undefined && !Object.hasOwn(simfile.access ?? {}, spec.access))
      throw new Error(`${holder} uses unknown access set ${spec.access}`);
  };
  const surface = (spec: AccessHolder): string | undefined => {
    const grants = holderGrants(simfile, spec);
    return [...grants.senses, ...grants.affordances].find((reference) => !isEngineReference(reference));
  };
  for (const [id, actor] of Object.entries(simfile.actors ?? {})) {
    known(`actor ${id}`, actor);
    const reference = surface(actor);
    if (reference !== undefined && actor.entity === undefined)
      throw new Error(`actor ${id} holds ${reference}, a world-surface resource, but has no entity for the world server to seat`);
    if (actor.entity !== undefined && simfile.world === undefined)
      throw new Error(`actor ${id} has an entity, but the world declares no id`);
  }
  for (const [id, cohort] of Object.entries(simfile.cohorts ?? {})) {
    known(`cohort ${id}`, cohort);
    const reference = surface(cohort);
    if (reference !== undefined)
      throw new Error(`cohort ${id} holds ${reference}, a world-surface resource; only an actor with an entity holds one`);
  }
};
