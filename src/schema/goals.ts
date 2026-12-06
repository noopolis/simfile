import { z } from "zod";

import { parseDurationSeconds } from "../kernel/duration.js";

import { simfileIdentifierSchema } from "./identifier.js";

/** Duration literals as the rest of the schema writes them (`30s`, `8m`, `1.5h`). */
export const goalDurationSchema = z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:ms|s|m|h|d|w)$/u, {
  message: "expected duration string (e.g. 30s, 8m, 1.5h)"
});

/** A time of day on the world clock, `HH:MM`. */
export const clockTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, {
  message: "expected a time of day such as \"09:00\""
});

/** The senses and affordances of the behavior contract. Closed and versioned. */
export const ACTOR_SENSES = ["sense:agenda", "sense:here"] as const;
export const ACTOR_AFFORDANCES = ["affordance:go"] as const;
/** A wired instrument is read as `sense:instrument/<id>`. */
export const INSTRUMENT_SENSE_PREFIX = "sense:instrument/";
export type InstrumentSense = `sense:instrument/${string}`;
export type ActorSense = typeof ACTOR_SENSES[number] | InstrumentSense;
export type ActorAffordance = typeof ACTOR_AFFORDANCES[number];

const instrumentSenseSchema = z.custom<InstrumentSense>((value) => typeof value === "string"
  && value.startsWith(INSTRUMENT_SENSE_PREFIX) && simfileIdentifierSchema.safeParse(value.slice(INSTRUMENT_SENSE_PREFIX.length)).success,
{ message: "expected sense:agenda, sense:here or sense:instrument/<instrument id>" });

const unique = <T>(label: string) => (values: readonly T[], context: z.RefinementCtx): void => {
  if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: `${label} grants must be unique` });
};

export const actorGrantsSchema = z.object({
  senses: z.array(z.union([z.enum(ACTOR_SENSES), instrumentSenseSchema])).default([]).superRefine(unique("sense")),
  affordances: z.array(z.enum(ACTOR_AFFORDANCES)).default([]).superRefine(unique("affordance"))
}).strict();

/** Days a goal repeats on: day `d` is kept when `d mod every` is listed in `on`. */
const goalDaysSchema = z.object({
  every: z.number().int().min(1),
  on: z.array(z.number().int().nonnegative()).min(1)
}).strict().superRefine((days, context) => {
  if (days.on.some((day) => day >= days.every)) context.addIssue({ code: "custom", message: "every day in on must be below every", path: ["on"] });
  if (new Set(days.on).size !== days.on.length) context.addIssue({ code: "custom", message: "days in on must be unique", path: ["on"] });
});

/**
 * The actor's own rule of thumb for a trip: "it takes about an hour". `about` is the typical
 * duration; `error` how far the actor's own belief may be off, drawn once per actor and goal.
 */
const takesSchema = z.union([goalDurationSchema, z.object({ about: goalDurationSchema, error: goalDurationSchema }).strict()])
  .refine((takes) => parseDurationSeconds(typeof takes === "string" ? takes : takes.about) > 0, { message: "a trip takes more than 0s" });

/**
 * A waypoint: a place passed on the way (required), or `{at, detour}`, passed unless that costs
 * more than `detour` (soft).
 */
export const throughEntrySchema = z.union([simfileIdentifierSchema, z.object({ at: simfileIdentifierSchema, detour: goalDurationSchema }).strict()]);
export type ThroughEntry = z.infer<typeof throughEntrySchema>;
export const throughPlace = (entry: ThroughEntry): string => typeof entry === "string" ? entry : entry.at;

/** A place and a time the actor holds: never a departure order. */
export const simfileGoalSchema = z.object({
  at: simfileIdentifierSchema,
  by: clockTimeSchema.optional(),
  early: goalDurationSchema.optional(),
  late: goalDurationSchema.optional(),
  give_up: goalDurationSchema.optional(),
  not_before: clockTimeSchema.optional(),
  days: goalDaysSchema.optional(),
  stay: goalDurationSchema.optional(),
  takes: takesSchema.optional(),
  through: z.array(throughEntrySchema).min(1).optional()
}).strict();

const marginSchema = z.union([
  goalDurationSchema,
  z.object({ uniform: z.tuple([goalDurationSchema, goalDurationSchema]) }).strict()
    .refine(({ uniform: [low, high] }) => parseDurationSeconds(low) <= parseDurationSeconds(high),
      { message: "a uniform margin runs from its smaller duration to its larger", path: ["uniform"] }),
  z.object({ normal: z.tuple([goalDurationSchema, goalDurationSchema]) }).strict(),
  z.object({ exponential: goalDurationSchema }).strict()
]);

/**
 * The built-in `goal_seeker`: leaves when now >= by - estimate - margin. Its parameter
 * schema is closed: `estimate` (habit, or a route `planner` it asks), `planner` (the
 * instrument it asks), `margin` (fixed, or drawn per trip), `learn` (how far one trip moves
 * a habit) and `modes` (preference per mode, 1 when unlisted).
 */
export const goalSeekerPolicySchema = z.object({
  kind: z.literal("goal_seeker"),
  estimate: z.enum(["habit", "planner"]).default("habit"),
  planner: simfileIdentifierSchema.optional(),
  margin: marginSchema.optional(),
  learn: z.number().min(0).max(1).optional(),
  modes: z.record(z.string().trim().min(1), z.number().finite().nonnegative()).optional(),
  // Opt in to changing course on the way when a sensed hold stops it; off, it sits every hold out.
  replan: z.boolean().optional()
}).strict().superRefine((policy, context) => {
  if (policy.estimate === "planner" && policy.planner === undefined)
    context.addIssue({ code: "custom", message: "estimate planner names the instrument it asks in planner", path: ["planner"] });
  if (policy.estimate !== "planner" && policy.planner !== undefined)
    context.addIssue({ code: "custom", message: "planner is only read with estimate: planner", path: ["planner"] });
});

export const simfilePoliciesSchema = z.record(simfileIdentifierSchema, goalSeekerPolicySchema)
  .superRefine((policies, context) => {
    if (Object.hasOwn(policies, "agent")) context.addIssue({ code: "custom", message: "agent names the external agent policy; give this policy another id", path: ["agent"] });
  });

export type SimfileGoal = z.infer<typeof simfileGoalSchema>;
export type SimfileActorGrants = z.infer<typeof actorGrantsSchema>;
export type GoalSeekerPolicy = z.infer<typeof goalSeekerPolicySchema>;
export type GoalMargin = z.infer<typeof marginSchema>;
