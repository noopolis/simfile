import { z } from "zod";

import { actorGrantsSchema, simfileGoalSchema } from "./goals.js";
import { simfileIdentifierSchema } from "./identifier.js";

/** Walking speed in metres per second, bounded so no derived walk is absurdly slow or fast. */
export const WALK_SPEED_BOUNDS = { min: 0.3, max: 3 } as const;
export const walkSpeedSchema = z.number().finite().min(WALK_SPEED_BOUNDS.min).max(WALK_SPEED_BOUNDS.max);

/** World-wide movement defaults. */
export const simfileMovementSchema = z.object({
  walk_speed: walkSpeedSchema.optional()
}).strict();

/**
 * A named actor: its own walking speed and, for one that holds goals, its policy (a
 * declared mechanical policy, or `agent` for an external mind), grants and goals.
 */
export const simfileActorSchema = z.object({
  walk_speed: walkSpeedSchema.optional(),
  policy: simfileIdentifierSchema.optional(),
  grants: actorGrantsSchema.optional(),
  goals: z.array(simfileGoalSchema).min(1).optional()
}).strict();

export const simfileActorsSchema = z.record(simfileIdentifierSchema, simfileActorSchema);

export type SimfileMovement = z.infer<typeof simfileMovementSchema>;
export type SimfileActor = z.infer<typeof simfileActorSchema>;
