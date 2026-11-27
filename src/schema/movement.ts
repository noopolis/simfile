import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";

export const simfilePlaceSchema = z.object({
  label: z.string().min(1).optional(),
  kind: z.enum(["room", "square"]).default("room")
}).strict();

export const simfileRouteSchema = z.object({
  from: simfileIdentifierSchema,
  to: simfileIdentifierSchema,
  mode: z.string().trim().min(1).optional(),
  travel_ticks: z.number().int().positive(),
  direction: z.enum(["bidirectional", "one_way"]).default("bidirectional")
}).strict();

export const simfileMoveSchema = z.object({
  action: z.literal("move"),
  route: simfileIdentifierSchema.optional(),
  agent: z.string().min(1),
  with: z.array(z.string().min(1)).min(1).optional(),
  to: simfileIdentifierSchema
}).strict().refine(move => {
  const riders = [move.agent, ...(move.with ?? [])];
  return new Set(riders).size === riders.length;
}, { path: ["with"], message: "each rider must appear once per move" });
