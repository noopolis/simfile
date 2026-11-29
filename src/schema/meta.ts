import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";

/** Neutral simulation identity metadata carried from a Simfile into recorded runs. */
export const simfileMetaSchema = z.object({
  name: simfileIdentifierSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1).max(2000).optional()
}).strict().transform((meta) => Object.freeze(meta));

export type SimfileMeta = z.infer<typeof simfileMetaSchema>;

export const resolveSimfileName = (
  name: string | undefined,
  meta: SimfileMeta | undefined,
  context: z.RefinementCtx
): string => {
  if (name !== undefined && meta?.name !== undefined && name !== meta.name) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "top-level name and meta.name must match when both are set",
      path: ["meta", "name"]
    });
    return z.NEVER;
  }
  const resolved = name ?? meta?.name;
  if (resolved === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "expected name or meta.name",
      path: ["name"]
    });
    return z.NEVER;
  }
  return resolved;
};
