import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";

export const simfilePlaceSchema = z.object({
  label: z.string().min(1).optional(),
  kind: z.enum(["room", "square"]).default("room")
}).strict();

const finite = z.number().finite();
export const bodyPoseSchema = z.tuple([finite, finite, finite, finite]);
const size = finite.positive();
export const simfileBodySchema = z.object({
  place: simfileIdentifierSchema,
  at: bodyPoseSchema,
  size: z.tuple([size, size, size])
}).strict();
const station = z.tuple([finite.min(0).max(1), finite, finite, finite, finite]);
const course = z.array(station).min(2).refine(points =>
  points[0]?.[0] === 0 && points.at(-1)?.[0] === 1 &&
  points.every((point, i) => !i || point[0] > points[i - 1]![0]),
{ message: "path progress must increase from zero to one" });
const clearance = z.union([z.object({ blocked: z.literal(true) }).strict(), z.object({
  body: z.string().min(1), path: course, reverse_path: course.optional()
}).strict()]);
export type BodyPose = z.infer<typeof bodyPoseSchema>;
export type BodySpec = z.infer<typeof simfileBodySchema>;
export type ClearanceCourse = z.infer<typeof course>;
export type RouteClearance = z.infer<typeof clearance>;

export const simfileRouteSchema = z.object({
  from: simfileIdentifierSchema,
  to: simfileIdentifierSchema,
  mode: z.string().trim().min(1).optional(),
  clearance: z.record(z.string().min(1), clearance).optional(),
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
