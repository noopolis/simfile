import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";

/** Walking speed in metres per second, bounded so no derived walk is absurdly slow or fast. */
export const WALK_SPEED_BOUNDS = { min: 0.3, max: 3 } as const;
export const walkSpeedSchema = z.number().finite().min(WALK_SPEED_BOUNDS.min).max(WALK_SPEED_BOUNDS.max);

/** World-wide movement defaults. */
export const simfileMovementSchema = z.object({
  walk_speed: walkSpeedSchema.optional()
}).strict();

/** A named actor's own body settings. */
export const simfileActorSchema = z.object({
  walk_speed: walkSpeedSchema.optional()
}).strict();

export const simfileActorsSchema = z.record(simfileIdentifierSchema, simfileActorSchema);

export type SimfileMovement = z.infer<typeof simfileMovementSchema>;
export type SimfileActor = z.infer<typeof simfileActorSchema>;
