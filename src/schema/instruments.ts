import { z } from "zod";

import { parseDurationSeconds } from "../kernel/duration.js";

import { goalDurationSchema } from "./goals.js";
import { simfileIdentifierSchema } from "./identifier.js";

/**
 * A route planner: a world service that answers journey queries from what it knows (the map,
 * walking speeds, stops, timetables and hours, and closures at least `latency` old). Every
 * `refresh` it publishes a snapshot; `error` adds seeded noise of up to that much to each answer.
 */
export const routePlannerSchema = z.object({
  kind: z.literal("route_planner"),
  latency: goalDurationSchema.default("0s"),
  refresh: goalDurationSchema,
  error: goalDurationSchema.optional()
}).strict().refine((planner) => parseDurationSeconds(planner.refresh) > 0, { message: "a planner refreshes after more than 0s", path: ["refresh"] });

export const simfileInstrumentsSchema = z.record(simfileIdentifierSchema, routePlannerSchema);

export type RoutePlannerSpec = z.infer<typeof routePlannerSchema>;
