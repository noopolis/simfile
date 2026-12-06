import { engineGrants, holderGrants, isEngineActor, isEngineReference, type AccessHolder } from "./access.js";
import { INSTRUMENT_SENSE_PREFIX } from "./goals.js";
import type { Simfile } from "./model.js";

/**
 * Cross-record checks for the one permission place: every `access` set's references are
 * declared, every `access` name is declared, a world-surface reference is held only by an
 * actor the world server seats (one with an `entity`), an entity needs a world to be seated
 * in, and engine grants on a seat-only agent produce a warning.
 */
export const validateAccess = (simfile: Simfile): string[] => {
  const warnings: string[] = [];
  for (const [id, set] of Object.entries(simfile.access ?? {})) {
    for (const sense of set.senses ?? []) {
      if (sense.startsWith(INSTRUMENT_SENSE_PREFIX)) {
        const instrument = sense.slice(INSTRUMENT_SENSE_PREFIX.length);
        if (!simfile.instruments?.[instrument])
          throw new Error(`access set ${id} grants ${sense}, but no instrument ${instrument} is declared`);
      } else if (!isEngineReference(sense) && simfile.world === undefined) {
        throw new Error(`access set ${id} holds ${sense}, a world-surface resource, but the world declares no id`);
      }
    }
    for (const affordance of set.affordances ?? []) {
      if (!isEngineReference(affordance) && simfile.world === undefined) {
        throw new Error(`access set ${id} holds ${affordance}, a world-surface resource, but the world declares no id`);
      }
    }
  }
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
    if (actor.entity !== undefined && !isEngineActor(simfile, id)) {
      const engine = engineGrants(simfile, actor);
      const unused = [...engine.senses, ...engine.affordances];
      if (unused.length > 0)
        warnings.push(`actor "${id}" has no presence (seated only in the world server), so engine grant${unused.length === 1 ? "" : "s"} ${unused.join(", ")} will not be served`);
    }
  }
  for (const [id, cohort] of Object.entries(simfile.cohorts ?? {})) {
    known(`cohort ${id}`, cohort);
    const reference = surface(cohort);
    if (reference !== undefined)
      throw new Error(`cohort ${id} holds ${reference}, a world-surface resource; only an actor with an entity holds one`);
  }
  return warnings;
};
