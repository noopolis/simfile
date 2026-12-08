import { z } from "zod";

import { holderAccessClasses, holderAccessProfile, type AccessHolder } from "./access.js";
import { simfileIdentifierPattern, simfileIdentifierSchema } from "./identifier.js";

const finite = z.number().finite();
const positive = finite.positive();
const MEMBER_ID = new RegExp(`^(${simfileIdentifierPattern})\\.(0|[1-9][0-9]*)$`, "u");

/** Speed bounds for movement profiles (m/s): wide enough for foot, ground, rail, water, and air movers. */
export const PROFILE_SPEED_BOUNDS = { min: 0.01, max: 1000 } as const;
export const profileSpeedSchema = finite.min(PROFILE_SPEED_BOUNDS.min).max(PROFILE_SPEED_BOUNDS.max);

const uniqueIdentifiers = (label: string) => z.array(simfileIdentifierSchema).min(1).superRefine((values, context) => {
  if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: `${label} must be unique` });
});

export const altitudeBandSchema = z.tuple([finite, finite]).refine(([min, max]) => min <= max, {
  message: "altitude band lower bound must be at most upper bound"
});

/**
 * A world-declared movement profile: kinematic speed, physical footprint, traversable link classes,
 * permitted resting area classes, right-of-way priority, optional vertical altitude band, and whether
 * crowds on it travel as flow groups.
 */
export const simfileMovementProfileSchema = z.object({
  speed: profileSpeedSchema,
  size: z.tuple([positive, positive, positive]).optional(),
  classes: uniqueIdentifiers("classes").optional(),
  rest_classes: uniqueIdentifiers("rest_classes").optional(),
  yield_priority: finite.default(0),
  altitude: altitudeBandSchema.optional(),
  switch_to: uniqueIdentifiers("switch_to").optional(),
  /** Cohort members on this profile travel as counted flow groups over the profile's classed links (needs `navigation.flow_groups`). */
  flow_groups: z.boolean().optional(),
  /**
   * How flow groups on this profile weigh a link when they choose a ride: a metre of a link carrying one of
   * these classes costs this many metres (the lowest listed class of the link wins; unlisted links cost 1).
   * Travel time still follows the real length. Needs `flow_groups`.
   */
  class_costs: z.record(simfileIdentifierSchema, finite.min(0.1).max(100)).optional()
}).strict();

export const simfileMovementProfilesSchema = z.record(simfileIdentifierSchema, simfileMovementProfileSchema);

export type SimfileMovementProfile = z.infer<typeof simfileMovementProfileSchema>;
export type AltitudeBand = z.infer<typeof altitudeBandSchema>;

export const GROUP_SPLIT_MODES = ["never", "on_capacity", "on_wait"] as const;
export type GroupSplitMode = typeof GROUP_SPLIT_MODES[number];
export const groupSplitSchema = z.enum(GROUP_SPLIT_MODES);

export const GROUP_REJOIN_MODES = ["at_destination", "next_node", "manual"] as const;
export type GroupRejoinMode = typeof GROUP_REJOIN_MODES[number];
export const groupRejoinSchema = z.enum(GROUP_REJOIN_MODES);

export const DEFAULT_GROUP_COHESION = 5;

/** A linked group of named actors that depart, move, and board together. */
export const simfileGroupSchema = z.object({
  members: z.array(simfileIdentifierSchema).min(2).superRefine((values, context) => {
    if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: "group members must be unique" });
  }),
  leader: simfileIdentifierSchema.optional(),
  cohesion: positive.optional(),
  split: groupSplitSchema.default("never"),
  rejoin: groupRejoinSchema.default("at_destination")
}).strict().superRefine((group, context) => {
  if (group.leader !== undefined && !group.members.includes(group.leader)) {
    context.addIssue({ code: "custom", message: "group leader must be one of its members", path: ["leader"] });
  }
});

export const simfileGroupsSchema = z.record(simfileIdentifierSchema, simfileGroupSchema);
export type SimfileGroup = z.infer<typeof simfileGroupSchema>;

/** Party size distribution for cohort linked groups: fixed integer >= 2 or uniform integer range. */
export const cohortGroupSizeSchema = z.union([
  z.number().int().min(2),
  z.object({ uniform: z.tuple([z.number().int().min(2), z.number().int().min(2)]) }).strict()
    .refine(({ uniform: [low, high] }) => low <= high, {
      message: "a uniform group_size range runs from its smaller value to its larger",
      path: ["uniform"]
    })
]);
export type CohortGroupSize = z.infer<typeof cohortGroupSizeSchema>;

/** Resolved movement capabilities for one actor, cohort member, or body. */
export interface ResolvedMovementProfile {
  readonly id?: string;
  readonly speed?: number;
  readonly size?: readonly [number, number, number];
  readonly diameter?: number;
  readonly classes?: ReadonlySet<string>;
  readonly restClasses?: readonly string[];
  readonly yieldPriority: number;
  readonly altitude?: readonly [number, number];
  readonly switchTo?: readonly string[];
}

export interface ProfileWorldView {
  readonly access?: Readonly<Record<string, AccessHolder>>;
  readonly actors?: Readonly<Record<string, AccessHolder & { readonly speed?: number; readonly walk_speed?: number }>>;
  readonly cohorts?: Readonly<Record<string, AccessHolder>>;
  readonly movement?: { readonly walk_speed?: number };
  readonly movement_profiles?: Readonly<Record<string, SimfileMovementProfile>>;
  readonly navigation?: { readonly foot_spacing?: number };
}

const DEFAULT_BODY_HEIGHT = 1.7;

const resolveHolder = (world: ProfileWorldView, actorId: string): (AccessHolder & { readonly speed?: number; readonly walk_speed?: number }) | undefined => {
  const named = world.actors?.[actorId];
  if (named) return named;
  const match = MEMBER_ID.exec(actorId);
  return match ? world.cohorts?.[match[1]!] : undefined;
};

/** Resolves a specific declared profile id (optionally inheriting holder classes for `actorId`). */
export const resolveProfileById = (
  world: ProfileWorldView,
  profileId: string | undefined,
  actorId?: string,
  memberSpeed?: number,
  memberWalkSpeed?: number
): ResolvedMovementProfile => {
  const holder = actorId !== undefined ? resolveHolder(world, actorId) : undefined;
  const spec = profileId !== undefined ? world.movement_profiles?.[profileId] : undefined;
  const grantedClasses = holder ? holderAccessClasses(world, holder) : [];
  const classList = [...(spec?.classes ?? []), ...grantedClasses];
  const classes = classList.length > 0 ? new Set(classList) : undefined;
  const spacing = world.navigation?.foot_spacing;
  const size = spec?.size ?? (spec ? [spacing ?? 0.65, spacing ?? 0.65, DEFAULT_BODY_HEIGHT] as const : undefined);
  const diameter = size ? Math.max(size[0], size[1]) : spacing;
  const isDefaultHolderProfile = holder !== undefined && holderAccessProfile(world, holder) === profileId;
  const speed = (isDefaultHolderProfile ? (memberSpeed ?? holder?.speed) : undefined)
    ?? spec?.speed
    ?? (isDefaultHolderProfile ? (memberWalkSpeed ?? holder?.walk_speed) : undefined)
    ?? world.movement?.walk_speed;
  return {
    ...(profileId !== undefined && { id: profileId }),
    ...(speed !== undefined && { speed }),
    ...(size !== undefined && { size }),
    ...(diameter !== undefined && { diameter }),
    ...(classes !== undefined && { classes }),
    ...(spec?.rest_classes !== undefined && { restClasses: spec.rest_classes }),
    yieldPriority: spec?.yield_priority ?? 0,
    ...(spec?.altitude !== undefined && { altitude: spec.altitude }),
    ...(spec?.switch_to !== undefined && { switchTo: spec.switch_to })
  };
};

/** Resolves the effective movement profile, classes, speed, footprint, priority, and altitude band of an actor or cohort member. */
export const resolveMovementProfile = (
  world: ProfileWorldView,
  actorId: string,
  memberSpeed?: number,
  memberWalkSpeed?: number
): ResolvedMovementProfile => {
  const holder = resolveHolder(world, actorId);
  const profileId = holder ? holderAccessProfile(world, holder) : undefined;
  return resolveProfileById(world, profileId, actorId, memberSpeed, memberWalkSpeed);
};

/** Whether a link with optional `classes` and endpoint elevations `[fromY, toY]` is traversable by `classes` and `altitude`. */
export const linkAllowedForProfile = (
  linkClasses: readonly string[] | undefined,
  fromY: number,
  toY: number,
  classes: ReadonlySet<string> | undefined,
  altitude: readonly [number, number] | undefined
): boolean => {
  if (altitude !== undefined && (fromY < altitude[0] || fromY > altitude[1] || toY < altitude[0] || toY > altitude[1])) {
    return false;
  }
  if (!linkClasses || linkClasses.length === 0) return true;
  if (!classes || classes.size === 0) return false;
  return linkClasses.some((cls) => classes.has(cls));
};

/** Whether a mover whose profile declares `restClasses` may stop, park, or rest at a place with `placeClasses`. */
export const placeRestAllowed = (
  placeClasses: readonly string[] | undefined,
  restClasses: readonly string[] | undefined
): boolean => {
  if (!restClasses || restClasses.length === 0) return true;
  if (!placeClasses || placeClasses.length === 0) return false;
  return placeClasses.some((cls) => restClasses.includes(cls));
};

/** Stable cache key for a mover's network traversal filter (classes + altitude band). Empty string for unrestricted default walkers. */
export const profileFilterKey = (
  classes: ReadonlySet<string> | undefined,
  altitude: readonly [number, number] | undefined
): string => {
  if ((!classes || classes.size === 0) && altitude === undefined) return "";
  const clsPart = classes && classes.size > 0 ? [...classes].sort().join(",") : "";
  const altPart = altitude !== undefined ? `${altitude[0]}..${altitude[1]}` : "";
  return `${clsPart}|${altPart}`;
};
