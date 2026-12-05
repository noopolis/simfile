import { z } from "zod";

import { parseLocalResourceReference, parseWorldId, type LocalResourceReference, type WorldId } from "../world/addresses.js";
import { simfileIdentifierSchema } from "./identifier.js";

const parsedWorldIdSchema = z.unknown().transform((value, context): WorldId => {
  try {
    return parseWorldId(value);
  } catch (error) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: error instanceof Error ? error.message : String(error) });
    return z.NEVER;
  }
});

const parsedLocalReferenceSchema = z.unknown().transform((value, context): LocalResourceReference => {
  try {
    return parseLocalResourceReference(value);
  } catch (error) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: error instanceof Error ? error.message : String(error) });
    return z.NEVER;
  }
});

const localReferenceOfKind = (kind: "entity" | "sense" | "affordance") =>
  parsedLocalReferenceSchema.superRefine((reference, context) => {
    if (!reference.startsWith(`${kind}:`)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `expected local ${kind}: reference` });
    }
  });

const uniqueLocalReferences = (kind: "sense" | "affordance") =>
  (references: readonly LocalResourceReference[], context: z.RefinementCtx): void => {
    if (new Set(references).size !== references.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `${kind} grants must be unique` });
    }
  };

export const simfileWorldGrantSchema = z.object({
  entity: localReferenceOfKind("entity"),
  senses: z.array(localReferenceOfKind("sense")).default([])
    .superRefine(uniqueLocalReferences("sense"))
    .transform((references) => Object.freeze([...references])),
  affordances: z.array(localReferenceOfKind("affordance")).default([])
    .superRefine(uniqueLocalReferences("affordance"))
    .transform((references) => Object.freeze([...references]))
}).strict().transform((grant) => Object.freeze(grant));

export const simfileWorldSchema = z.object({
  id: parsedWorldIdSchema,
  grants: z.record(simfileIdentifierSchema, simfileWorldGrantSchema)
    .transform((grants) => Object.freeze({ ...grants }))
}).strict().transform((world) => Object.freeze(world));

