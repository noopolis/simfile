import { z } from "zod";

import { parseDurationSeconds } from "../kernel/duration.js";
import { WALK_SPEED_BOUNDS } from "./actors.js";
import { holderAccessFields } from "./access.js";
import { clockTimeSchema, goalDurationSchema, simfileGoalSchema } from "./goals.js";
import { simfileIdentifierSchema } from "./identifier.js";
import { cohortGroupSizeSchema, groupRejoinSchema, groupSplitSchema, PROFILE_SPEED_BOUNDS } from "./profiles.js";

/** Largest cohort: members are expanded from a seed, so the count costs no source bytes. */
export const COHORT_MAX_COUNT = 1_000_000;

const seconds = (value: string): number => parseDurationSeconds(value);
const clockSeconds = (value: string): number => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours! * 3600 + minutes! * 60;
};

const ordered = <T>(read: (value: T) => number) => ({ uniform: [low, high] }: { uniform: readonly [T, T] }) => read(low) <= read(high);
const ORDER = { message: "a uniform range runs from its smaller value to its larger", path: ["uniform"] };

/**
 * A value drawn from one of the frozen distributions, or fixed. The field's own form (a duration, a
 * time of day or a number) parses the value and the range ends; a normal's spread of a time of day
 * is a duration. Every drawn value is clamped to the field's bounds.
 */
const durationValueSchema = z.union([
  goalDurationSchema,
  z.object({ uniform: z.tuple([goalDurationSchema, goalDurationSchema]) }).strict().refine(ordered(seconds), ORDER),
  z.object({ normal: z.tuple([goalDurationSchema, goalDurationSchema]) }).strict(),
  z.object({ exponential: goalDurationSchema }).strict()
]);

const clockValueSchema = z.union([
  clockTimeSchema,
  z.object({ uniform: z.tuple([clockTimeSchema, clockTimeSchema]) }).strict().refine(ordered(clockSeconds), ORDER),
  z.object({ normal: z.tuple([clockTimeSchema, goalDurationSchema]) }).strict()
]);

const numberValueSchema = (min: number, max: number) => z.union([
  z.number().finite().min(min).max(max),
  z.object({ uniform: z.tuple([z.number().finite(), z.number().finite()]) }).strict().refine(ordered((value: number) => value), ORDER),
  z.object({ normal: z.tuple([z.number().finite(), z.number().finite().nonnegative()]) }).strict(),
  z.object({ exponential: z.number().finite().positive() }).strict()
]);

export type DurationValue = z.infer<typeof durationValueSchema>;
export type ClockValue = z.infer<typeof clockValueSchema>;
export type NumberValue = z.infer<ReturnType<typeof numberValueSchema>>;

/**
 * The bounded parameter schema of each built-in policy kind. A cohort's `params` must match its
 * policy's: unknown parameters are rejected. Each is drawn once per member.
 */
export const goalSeekerParamsSchema = z.object({
  margin: durationValueSchema.optional(),
  walk_speed: numberValueSchema(WALK_SPEED_BOUNDS.min, WALK_SPEED_BOUNDS.max).optional(),
  speed: numberValueSchema(PROFILE_SPEED_BOUNDS.min, PROFILE_SPEED_BOUNDS.max).optional(),
  learn: numberValueSchema(0, 1).optional()
}).strict();
export type GoalSeekerParams = z.infer<typeof goalSeekerParamsSchema>;

/** Bounds every drawn parameter is clamped to. */
export const PARAM_BOUNDS = {
  margin: { min: 0, max: Number.POSITIVE_INFINITY },
  walk_speed: WALK_SPEED_BOUNDS,
  speed: PROFILE_SPEED_BOUNDS,
  learn: { min: 0, max: 1 }
} as const;

/** Weighted places: equal weights as a list, or a weight per place. */
const weightedPlacesSchema = z.union([
  z.array(simfileIdentifierSchema).min(1),
  z.record(simfileIdentifierSchema, z.number().finite().positive())
    .refine((weights) => Object.keys(weights).length > 0, { message: "name at least one place" })
]);
export type WeightedPlaces = z.infer<typeof weightedPlacesSchema>;

/**
 * A goal every member holds. `at` is a place, one of the cohort's anchors (each member's own) or
 * weighted places drawn per member per day; `by`, `not_before` and `stay` may be distributions,
 * drawn per member per day.
 */
export const cohortGoalSchema = simfileGoalSchema.extend({
  at: z.union([simfileIdentifierSchema, z.record(simfileIdentifierSchema, z.number().finite().positive())
    .refine((weights) => Object.keys(weights).length > 0, { message: "name at least one place" })]),
  by: clockValueSchema.optional(),
  not_before: clockValueSchema.optional(),
  stay: durationValueSchema.optional()
}).strict();
export type CohortGoal = z.infer<typeof cohortGoalSchema>;

/** A group with a count: no member is written in the file. */
export const simfileCohortSchema = z.object({
  count: z.number().int().min(1).max(COHORT_MAX_COUNT),
  /** Names the cohort's draw streams; defaults to the cohort id. */
  seed: simfileIdentifierSchema.optional(),
  policy: simfileIdentifierSchema,
  /** The anchor each member is at on day 0; defaults to the first anchor. */
  start: simfileIdentifierSchema.optional(),
  ...holderAccessFields,
  /** Maximum scheduling window for grouping equal itineraries, in simulated seconds. Default 600. */
  flow_window_seconds: z.number().int().positive().max(600).optional(),
  /** Optional linked-party partitioning for cohort members. */
  group_size: cohortGroupSizeSchema.optional(),
  cohesion: z.number().finite().positive().optional(),
  split: groupSplitSchema.optional(),
  rejoin: groupRejoinSchema.optional(),
  params: goalSeekerParamsSchema.default({}),
  anchors: z.record(simfileIdentifierSchema, weightedPlacesSchema)
    .refine((anchors) => Object.keys(anchors).length > 0, { message: "a cohort names at least one anchor" }),
  goals: z.array(cohortGoalSchema).min(1)
}).strict();

export const simfileCohortsSchema = z.record(simfileIdentifierSchema, simfileCohortSchema);

export type SimfileCohort = z.infer<typeof simfileCohortSchema>;

export const TRIP_DETAILS = ["crowd", "everyone"] as const;
export type TripDetail = typeof TRIP_DETAILS[number];

/** A member id: `<cohort>.<index>`, index from 0. The dot is outside the identifier grammar. */
export const memberId = (cohort: string, index: number): string => `${cohort}.${index}`;

const MEMBER_ID = /^([a-z][a-z0-9]*(?:[-_][a-z0-9]+)*)\.(0|[1-9][0-9]*)$/u;

/** The cohort and index a member id names, if it has that form. */
export const parseMemberId = (id: string): { cohort: string; index: number } | undefined => {
  const match = MEMBER_ID.exec(id);
  return match ? { cohort: match[1]!, index: Number(match[2]) } : undefined;
};
