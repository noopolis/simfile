import { z } from "zod";

import { entityReferenceSchema, holderAccessFields } from "./access.js";
import { simfileGoalSchema } from "./goals.js";
import { simfileIdentifierSchema } from "./identifier.js";
import { profileSpeedSchema } from "./profiles.js";

/** Walking speed in metres per second, bounded so no derived walk is absurdly slow or fast. */
export const WALK_SPEED_BOUNDS = { min: 0.3, max: 3 } as const;
export const walkSpeedSchema = z.number().finite().min(WALK_SPEED_BOUNDS.min).max(WALK_SPEED_BOUNDS.max);

/** World-wide movement defaults. */
export const simfileMovementSchema = z.object({
  walk_speed: walkSpeedSchema.optional()
}).strict();

/**
 * A named actor: its own walking speed, its policy (a declared mechanical policy, or `agent`
 * for an external mind), its permissions (an `access` set and inline `senses` and
 * `affordances`), its `entity` when the world server seats it, and its goals.
 */
export const simfileActorSchema = z.object({
  walk_speed: walkSpeedSchema.optional(),
  speed: profileSpeedSchema.optional(),
  policy: simfileIdentifierSchema.optional(),
  ...holderAccessFields,
  entity: entityReferenceSchema.optional(),
  goals: z.array(simfileGoalSchema).min(1).optional()
}).strict();

export const simfileActorsSchema = z.record(simfileIdentifierSchema, simfileActorSchema);

export type SimfileMovement = z.infer<typeof simfileMovementSchema>;
export type SimfileActor = z.infer<typeof simfileActorSchema>;
