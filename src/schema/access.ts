import { z } from "zod";

import { parseLocalResourceReference, parseWorldId, type LocalResourceReference, type WorldId } from "../world/addresses.js";
import { ACTOR_AFFORDANCES, ACTOR_SENSES, INSTRUMENT_SENSE_PREFIX, type InstrumentSense } from "./goals.js";
import { simfileIdentifierSchema } from "./identifier.js";

/**
 * The one permission place. Every sense and affordance anyone holds is written on an actor or a
 * cohort, directly or through a named `access` set. The engine's own references (`sense:agenda`,
 * `sense:here`, `sense:instrument/<id>`, `affordance:go`) are served by the goal engine; every
 * other reference is a world-surface resource, served by the world server to an actor with an
 * `entity`.
 */

const isLocalReferenceOf = (value: unknown, kind: "entity" | "sense" | "affordance"): boolean => {
  try {
    return parseLocalResourceReference(value).startsWith(`${kind}:`);
  } catch {
    return false;
  }
};

const instrumentSense = (value: unknown): value is InstrumentSense => typeof value === "string"
  && value.startsWith(INSTRUMENT_SENSE_PREFIX) && simfileIdentifierSchema.safeParse(value.slice(INSTRUMENT_SENSE_PREFIX.length)).success;

/** Whether the goal engine serves this reference itself. */
export const isEngineReference = (reference: string): boolean =>
  (ACTOR_SENSES as readonly string[]).includes(reference) || (ACTOR_AFFORDANCES as readonly string[]).includes(reference) || instrumentSense(reference);

const senseReferenceSchema = z.string().refine((value) => instrumentSense(value) || isLocalReferenceOf(value, "sense"),
  { message: "expected sense:agenda, sense:here, sense:instrument/<instrument id> or a world-surface sense:<id>" });
const affordanceReferenceSchema = z.string().refine((value) => isLocalReferenceOf(value, "affordance"),
  { message: "expected affordance:go or a world-surface affordance:<id>" });
export const entityReferenceSchema = z.string().refine((value) => isLocalReferenceOf(value, "entity"),
  { message: "expected a local entity:<id> reference" }).transform((value) => value as LocalResourceReference);

const uniqueList = <T extends z.ZodTypeAny>(item: T, label: string) => z.array(item).superRefine((values, context) => {
  if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: `${label} must be unique` });
});

/** Senses, affordances, movement classes, and profile, as an access set and every holder write them. */
export const accessFields = {
  senses: uniqueList(senseReferenceSchema, "senses").optional(),
  affordances: uniqueList(affordanceReferenceSchema, "affordances").optional(),
  classes: uniqueList(simfileIdentifierSchema, "classes").min(1).optional(),
  profile: simfileIdentifierSchema.optional()
};

/** A named permission set, referenced by name from actors and cohorts. */
export const simfileAccessSetSchema = z.object(accessFields).strict();
export const simfileAccessSchema = z.record(simfileIdentifierSchema, simfileAccessSetSchema);

/** The keys a holder (an actor or a cohort) writes its permissions with. */
export const holderAccessFields = { access: simfileIdentifierSchema.optional(), ...accessFields };

/** The world's identity. Its participants are the actors with an `entity`. */
export const simfileWorldSchema = z.object({
  id: z.unknown().transform((value, context): WorldId => {
    try {
      return parseWorldId(value);
    } catch (error) {
      context.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
      return z.NEVER;
    }
  })
}).strict().transform((world) => Object.freeze(world));

export type SimfileAccessSet = z.infer<typeof simfileAccessSetSchema>;
export type SimfileWorld = z.infer<typeof simfileWorldSchema>;

export interface AccessHolder {
  readonly access?: string;
  readonly senses?: readonly string[];
  readonly affordances?: readonly string[];
  readonly classes?: readonly string[];
  readonly profile?: string;
}

export interface HolderGrants {
  readonly senses: readonly string[];
  readonly affordances: readonly string[];
}

interface AccessSource {
  readonly access?: Readonly<Record<string, AccessHolder>>;
}

const union = (...lists: (readonly string[] | undefined)[]): readonly string[] => Object.freeze([...new Set(lists.flatMap((list) => list ?? []))]);

/** Everything a holder may sense and do: its access set, then what it adds inline. */
export const holderGrants = (simfile: AccessSource, holder: AccessHolder): HolderGrants => {
  const set = holder.access === undefined ? undefined : simfile.access?.[holder.access];
  return Object.freeze({ senses: union(set?.senses, holder.senses), affordances: union(set?.affordances, holder.affordances) });
};

/** Network classes granted to a holder through its access set and inline `classes`. */
export const holderAccessClasses = (simfile: AccessSource, holder: AccessHolder): readonly string[] => {
  const set = holder.access === undefined ? undefined : simfile.access?.[holder.access];
  return union(set?.classes, holder.classes);
};

/** Movement profile assigned to a holder inline, else by its access set. */
export const holderAccessProfile = (simfile: AccessSource, holder: AccessHolder): string | undefined => {
  if (holder.profile !== undefined) return holder.profile;
  return holder.access === undefined ? undefined : simfile.access?.[holder.access]?.profile;
};

/** The part of a holder's grants the goal engine serves. */
export const engineGrants = (simfile: AccessSource, holder: AccessHolder): HolderGrants => {
  const grants = holderGrants(simfile, holder);
  return Object.freeze({ senses: grants.senses.filter(isEngineReference), affordances: grants.affordances.filter(isEngineReference) });
};

/** One world participant's grant, as the world server binds it. */
export interface SimfileWorldGrant {
  readonly entity: LocalResourceReference;
  readonly senses: readonly LocalResourceReference[];
  readonly affordances: readonly LocalResourceReference[];
}

/** The world's identity and the grants of its participants, derived from the actors. */
export interface SimfileWorldAccess {
  readonly id: WorldId;
  readonly grants: Readonly<Record<string, SimfileWorldGrant>>;
}

interface WorldSource extends AccessSource {
  readonly world?: SimfileWorld;
  readonly actors?: Readonly<Record<string, AccessHolder & { readonly entity?: LocalResourceReference }>>;
}

/**
 * The world server's participants: every actor with an `entity`, holding the world-surface part
 * of its grants. Undefined when the world declares no id.
 */
export const worldAccess = (simfile: WorldSource): SimfileWorldAccess | undefined => {
  if (simfile.world === undefined) return undefined;
  const grants: Record<string, SimfileWorldGrant> = {};
  for (const [id, actor] of Object.entries(simfile.actors ?? {})) {
    if (actor.entity === undefined) continue;
    const held = holderGrants(simfile, actor);
    const surface = (references: readonly string[]) =>
      Object.freeze(references.filter((reference) => !isEngineReference(reference)) as LocalResourceReference[]);
    grants[id] = Object.freeze({ entity: actor.entity, senses: surface(held.senses), affordances: surface(held.affordances) });
  }
  return Object.freeze({ id: simfile.world.id, grants: Object.freeze(grants) });
};

/** The ids of the world server's participants, sorted. */
export const worldParticipants = (simfile: WorldSource): string[] => Object.keys(worldAccess(simfile)?.grants ?? {}).sort();

interface ActorSource {
  readonly presence: Readonly<Record<string, string>>;
  readonly actors?: Readonly<Record<string, { readonly policy?: string }>>;
}

/**
 * Whether the goal engine runs this actor: one with a mechanical policy, or an agent with a body
 * (a presence). An agent with no presence is a mind the world server seats through its entity.
 */
export const isEngineActor = (simfile: ActorSource, id: string): boolean => {
  const policy = simfile.actors?.[id]?.policy;
  return policy !== undefined && (policy !== "agent" || simfile.presence[id] !== undefined);
};
