import { z } from "zod";

import { cloneDynamicsJsonObject } from "../dynamics/canonicalJson.js";
import { DYNAMICS_BUILD_CONTRACT } from "../dynamics/buildInput.js";
import { NAME_PATTERN } from "../dynamics/validation.js";
import { DYNAMICS_LIMITS } from "../dynamics/limits.js";
import type { DynamicsJsonObject } from "../dynamics/types.js";
import { simfileIdentifierPattern, simfileIdentifierSchema } from "./identifier.js";
import { resolveSimfileName, simfileMetaSchema } from "./meta.js";
import { simfileActorsSchema, simfileMovementSchema } from "./actors.js";
import { simfilePoliciesSchema } from "./goals.js";
import { simfileInstrumentsSchema } from "./instruments.js";
import { simfileCohortsSchema } from "./cohorts.js";
import { simfileFidelitySchema } from "./fidelity.js";
import { simfileGroupsSchema, simfileMovementProfilesSchema } from "./profiles.js";
// Named here so declaration output refers to these types directly, not through the package barrel.
import type { LocalResourceReference, WorldId } from "../world/addresses.js";
import { simfileAccessSchema, simfileWorldSchema } from "./access.js";
import { navigationSchema, simfileBodySchema, simfileMoveSchema, simfilePlaceSchema, simfileRouteSchema, simfileServiceSchema } from "./movement.js";

export { simfileIdentifierSchema } from "./identifier.js";
export { simfileAccessSchema, simfileAccessSetSchema, simfileWorldSchema, holderGrants, holderAccessClasses, holderAccessProfile, engineGrants, worldAccess, worldParticipants, isEngineReference } from "./access.js";
export type { AccessHolder, HolderGrants, SimfileAccessSet, SimfileWorld, SimfileWorldAccess, SimfileWorldGrant } from "./access.js";
export { navigationSchema, simfilePlaceSchema, simfileRouteSchema, simfileServiceSchema } from "./movement.js";
export { simfileGroupsSchema, simfileMovementProfilesSchema, resolveMovementProfile, resolveProfileById, linkAllowedForProfile, placeRestAllowed, profileFilterKey } from "./profiles.js";
export type { SimfileGroup, SimfileMovementProfile, ResolvedMovementProfile, GroupSplitMode, GroupRejoinMode } from "./profiles.js";
export { FIDELITY_LEVELS, ENCOUNTER_KINDS, DEFAULT_ENCOUNTERS, simfileFidelitySchema, simfileFidelitySpanSchema, simfileEncountersSchema, parseFidelityOverrideSpec, formatFidelitySchedule } from "./fidelity.js";
export type { FidelityLevel, EncounterKind, SimfileFidelity, SimfileFidelitySpan, SimfileEncounters, FidelityTickSpan } from "./fidelity.js";

/** Every Simfile language version this package reads. 0.1 is lowered to 0.2 as it is read. */
export const SIMFILE_VERSIONS = ["0.1", "0.2"] as const;
export type SimfileVersion = typeof SIMFILE_VERSIONS[number];
export const CURRENT_SIMFILE_VERSION: SimfileVersion = "0.2";

const simfileDurationSchema = z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:ms|s|m|h|d|w)$/u, {
  message: "expected duration string (e.g. 20s, 1.5m, 2h)"
});

export const simfileRangeSchema = z.string().regex(
  new RegExp(`^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?\\.\\.-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$`),
  { message: "expected range string like 0..1" }
).superRefine((value, context) => {
  const [start, end] = value.split("..");
  if (Number.parseFloat(start) >= Number.parseFloat(end)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "range lower bound must be less than upper bound",
      path: []
    });
  }
});

const scopeAgentPattern = new RegExp(`^agent:${simfileIdentifierPattern}$`); const scopeTeamPattern = new RegExp(`^team:${simfileIdentifierPattern}$`);
const scopeRoomPattern = new RegExp(`^room:${simfileIdentifierPattern}:${simfileIdentifierPattern}$`); const scopePairPattern = new RegExp(`^pair:${simfileIdentifierPattern}:${simfileIdentifierPattern}$`);
const simfileRoomScopeSchema = z.string().regex(scopeRoomPattern, {
  message: "expected room scope (room:<network>:<room>)"
});
const simfileAgentScopeSchema = z.string().regex(scopeAgentPattern, {
  message: "expected agent scope (agent:<id>)"
});

const simfileScopeSchema = z.string().refine((value) => {
  return value === "global"
    || scopeAgentPattern.test(value)
    || scopeTeamPattern.test(value)
    || scopeRoomPattern.test(value)
    || scopePairPattern.test(value);
}, {
  message: "expected scope string global | agent:<id> | room:<network>:<room> | team:<id> | pair:<a>:<b>"
});

export const simfileEventKinds = [
  "clock.sync", "fidelity.changed", "presence.arrived", "presence.left", "presence.rerouted", "service.boarded", "service.alighted", "navigation.closed", "navigation.opened", "rule.fired",
  "world.message", "world.dm", "world.act", "marker.seen", "goal.met", "goal.late", "goal.missed",
  "instrument.published", "instrument.answered", "group.split", "group.rejoined", "profile.switched",
  "encounter.met", "encounter.talked", "encounter.delayed"
] as const;

const simfileEventKindSchema = z.string().max(DYNAMICS_LIMITS.identifier_code_units).regex(NAME_PATTERN);

const simfileWhenLeafSchema = z.union([
  z.object({
    variable: simfileIdentifierSchema,
    above: z.number().optional(),
    below: z.number().optional(),
    for: simfileDurationSchema.optional()
  }).strict().refine((value) => value.above !== undefined || value.below !== undefined, {
    message: "variable condition requires above and/or below"
  }),
  z.object({
    phase: simfileIdentifierSchema
  }).strict(),
  z.object({
    event: simfileEventKindSchema,
    target: z.string().optional(),
    actor: z.string().optional(),
    scope: simfileScopeSchema.optional()
  }).strict()
]);

export const simfileWhenSchema: z.ZodTypeAny = z.lazy(() => z.union([
  simfileWhenLeafSchema,
  z.object({
    all: z.array(simfileWhenSchema).min(1)
  }).strict(),
  z.object({
    any: z.array(simfileWhenSchema).min(1)
  }).strict(),
  z.object({
    not: simfileWhenSchema
  }).strict()
]));

export const simfileClockSchema = z.object({
  seed: z.string().min(1),
  tick: simfileDurationSchema,
  sim_per_tick: simfileDurationSchema.optional(),
  phases: z.record(simfileIdentifierSchema, z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)).default({})
}).strict();

const simfileMeasureSchema = z.object({
  kind: z.enum(["messages_in", "token_mentions", "marker_violations", "distinct_speakers", "mentions_of", "ticks_since_last_message"]),
  scope: simfileScopeSchema.optional(),
  window: simfileDurationSchema
}).strict();

const simfileDerivedSchema = z.object({
  eq: z.string().min(1)
}).strict();

const simfileDynamicsConfigSchema = z.unknown().transform((value, context): DynamicsJsonObject => {
  try {
    return cloneDynamicsJsonObject(value, "dynamics.config");
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : String(error)
    });
    return z.NEVER;
  }
});

const simfileDynamicsModuleSchema = z.string().trim().min(1)
  .max(DYNAMICS_LIMITS.identifier_code_units)
  .superRefine((value, context) => {
    const segments = value.slice(2).split("/");
    if (
      !value.startsWith("./")
      || value.startsWith("/")
      || value.includes("\\")
      || value.includes("\0")
      || value.includes("?")
      || value.includes("#")
      || /^[a-z][a-z0-9+.-]*:/iu.test(value)
      || segments.some((segment) => !/^[a-z0-9._-]+$/iu.test(segment) || segment === "." || segment === "..")
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "dynamics.module must be a portable project-relative path"
      });
    }
    if (
      !DYNAMICS_BUILD_CONTRACT.allowedExtensions.some((extension) => value.endsWith(extension))
      || value.endsWith(".d.ts")
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "dynamics.module must reference a .ts or .mjs module"
      });
    }
  });

const simfileProjectModuleSchema = (label: string, extensions: readonly string[]) =>
  z.string().trim().min(1).max(DYNAMICS_LIMITS.identifier_code_units)
    .superRefine((value, context) => {
      const segments = value.slice(2).split("/");
      if (!value.startsWith("./") || value.startsWith("/") || value.includes("\\")
        || value.includes("\0") || value.includes("?") || value.includes("#")
        || /^[a-z][a-z0-9+.-]*:/iu.test(value)
        || segments.some((segment) => !/^[a-z0-9._-]+$/iu.test(segment)
          || segment === "." || segment === "..")
        || !extensions.some((extension) => value.endsWith(extension))) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be a portable project-relative ${extensions.join(" or ")} module`,
        });
      }
    });

export const simfileDynamicsSchema = z.object({
  module: simfileDynamicsModuleSchema,
  writes: z.array(simfileIdentifierSchema).optional(),
  event_kinds: z.array(simfileEventKindSchema).optional(),
  config: simfileDynamicsConfigSchema.default({})
}).strict();

export const simfileWorldSidecarSchema = z.object({
  binding: simfileProjectModuleSchema("world_sidecar.binding", [".mjs", ".js"]),
  composer: simfileProjectModuleSchema("world_sidecar.composer", [".ts", ".mts", ".mjs"]),
}).strict().transform((value) => Object.freeze(value));

const simfileVariableSchema = z.object({
  scope: simfileScopeSchema,
  initial: z.number().optional(),
  range: simfileRangeSchema,
  measure: simfileMeasureSchema.optional(),
  derive: simfileDerivedSchema.optional(),
  fed_by: simfileIdentifierSchema.optional()
}).refine((value) => {
  const sourceCount = Number(value.measure !== undefined) + Number(value.derive !== undefined) + Number(value.fed_by !== undefined);
  return sourceCount <= 1;
}, {
  message: "variables must use at most one of measure, derive, or fed_by"
}).strict();

const simfileGeneratorDeterministicSchema = z.object({
  kind: z.literal("deterministic"),
  when: simfileWhenSchema.optional(),
  variable: simfileIdentifierSchema,
  delta: z.number().optional(),
  delta_eq: z.string().optional(),
  set_eq: z.string().optional()
}).refine((value) => {
  const writerCount = Number(value.delta !== undefined) + Number(value.delta_eq !== undefined) + Number(value.set_eq !== undefined);
  return writerCount === 1;
}, {
  message: "deterministic generators require exactly one of delta, delta_eq, or set_eq"
}).strict();

// A distribution parameter: a constant or an `eq` expression read when the draw happens.
const simfileDrawParameterSchema = z.union([z.number(), z.string().trim().min(1)]);

const simfileGeneratorStochasticSchema = z.object({
  kind: z.literal("stochastic"),
  when: simfileWhenSchema.optional(),
  variable: simfileIdentifierSchema,
  uniform: z.tuple([z.number(), z.number()]).optional(),
  normal: z.tuple([simfileDrawParameterSchema, simfileDrawParameterSchema]).optional(),
  exponential: simfileDrawParameterSchema.optional()
}).refine((value) => Number(value.uniform !== undefined) + Number(value.normal !== undefined)
  + Number(value.exponential !== undefined) === 1, {
  message: "stochastic generators require exactly one of uniform, normal, or exponential"
}).strict();

// A chain over states 0..n-1: row i holds the per-tick probability of moving from state i to each state j.
// The diagonal is 0; staying is whatever probability remains.
const simfileGeneratorMarkovSchema = z.object({
  kind: z.literal("markov"),
  when: simfileWhenSchema.optional(),
  variable: simfileIdentifierSchema,
  transitions: z.array(z.array(simfileDrawParameterSchema).min(2).max(16)).min(2).max(16)
}).superRefine((value, context) => {
  value.transitions.forEach((row, from) => {
    if (row.length !== value.transitions.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["transitions", from],
        message: "markov transitions must be a square matrix" });
    } else if (row[from] !== 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["transitions", from, from],
        message: "markov transitions keep 0 on the diagonal; staying is the remaining probability" });
    }
  });
}).strict();

export const simfileGeneratorSchema = z.union([
  simfileGeneratorDeterministicSchema,
  simfileGeneratorStochasticSchema,
  simfileGeneratorMarkovSchema
]);

export const simfileRuleActionSchema = z.union([
  z.object({
    action: z.literal("moltnet:message"),
    to: simfileRoomScopeSchema,
    content: z.string().min(1)
  }).strict(),
  z.object({
    action: z.literal("moltnet:dm"),
    to: simfileAgentScopeSchema,
    content: z.string().min(1)
  }).strict(),
  z.object({
    action: z.literal("variable:set"),
    variable: simfileIdentifierSchema,
    value: z.number()
  }).strict(),
  z.object({
    action: z.literal("variable:delta"),
    variable: simfileIdentifierSchema,
    value: z.number()
  }).strict(),
  simfileMoveSchema
]);
export const simfileRuleSchema = z.object({
  fire: z.enum(["once", "per_crossing"]).default("per_crossing"),
  when: simfileWhenSchema,
  do: z.array(simfileRuleActionSchema).min(1)
}).strict();

export const simfileLedgerSchema = z.object({
  store: z.object({
    kind: z.enum(["jsonl", "sqlite", "postgres"]).default("jsonl"),
    path: z.string().min(1).optional()
  }).strict()
}).strict();

export const simfileTelemetrySchema = z.object({
  snapshot_every: z.number().int().positive().optional()
}).strict();

export const simfileMarkerSchema = z.object({
  text: z.array(z.string().min(1)).optional(),
  mode: z.enum(["containment", "propagation"]),
  scopes: z.array(simfileScopeSchema).min(1)
}).strict();

const simfileProbeExpectationSchema = z.union([
  z.object({ at_least: z.number().int().nonnegative() }).strict(),
  z.object({ at_most: z.number().int().nonnegative() }).strict(),
  z.object({ always: z.literal(true) }).strict(),
  z.object({ at_end: z.literal(true) }).strict()
]).superRefine((expectation, context) => {
  const keys = Object.keys(expectation);
  if (keys.length !== 1) context.addIssue({
    code: "custom", message: "expect must contain one of at_least, at_most, always, or at_end"
  });
});

export const simfileProbeSchema = z.object({
  when: simfileWhenSchema,
  expect: z.union([simfileProbeExpectationSchema, z.literal("always")]),
  after: simfileWhenSchema.optional(),
  correlate_by: z.string().regex(/^(?:actor|target|payload\.[a-zA-Z_][a-zA-Z0-9_-]*)$/u).optional(),
  within: simfileDurationSchema.optional()
}).superRefine((value, context) => {
  if (value.expect === "always" && !value.correlate_by) context.addIssue({ code: "custom", message: "use { always: true }" });
  if (value.correlate_by && !value.after) context.addIssue({ code: "custom", message: "correlate_by requires after" });
  if (value.within !== undefined && value.after === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "within requires after", path: ["within"] });
  }
  if (value.after !== undefined && value.within === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "after requires within", path: ["after"] });
  }
}).strict().transform(value => ({ ...value, expect: value.expect === "always" ? { always: true as const } : value.expect }));

export const simfileSchema = z.object({
  simfile_version: z.enum(SIMFILE_VERSIONS),
  name: simfileIdentifierSchema.optional(),
  meta: simfileMetaSchema.optional(),
  spawnfile: z.string().optional(),
  clock: simfileClockSchema,
  fidelity: simfileFidelitySchema.optional(),
  places: z.record(simfileIdentifierSchema, simfilePlaceSchema).default({}),
  movement: simfileMovementSchema.optional(),
  movement_profiles: simfileMovementProfilesSchema.optional(),
  access: simfileAccessSchema.optional(),
  actors: simfileActorsSchema.optional(),
  groups: simfileGroupsSchema.optional(),
  policies: simfilePoliciesSchema.optional(),
  instruments: simfileInstrumentsSchema.optional(),
  cohorts: simfileCohortsSchema.optional(),
  navigation: navigationSchema.optional(),
  services: z.record(z.string().min(1), simfileServiceSchema).optional(),
  bodies: z.record(z.string().min(1), simfileBodySchema).optional(),
  routes: z.record(simfileIdentifierSchema, simfileRouteSchema).default({}),
  presence: z.record(z.string().min(1), simfileIdentifierSchema).default({}),
  variables: z.record(simfileIdentifierSchema, simfileVariableSchema).default({}),
  generators: z.record(simfileIdentifierSchema, simfileGeneratorSchema).default({}),
  rules: z.record(simfileIdentifierSchema, simfileRuleSchema).default({}),
  world: simfileWorldSchema.optional(),
  world_sidecar: simfileWorldSidecarSchema.optional(),
  dynamics: simfileDynamicsSchema.optional(),
  ledger: simfileLedgerSchema.optional(),
  telemetry: simfileTelemetrySchema.optional(),
  markers: z.record(simfileIdentifierSchema, simfileMarkerSchema).default({}),
  probes: z.record(simfileIdentifierSchema, simfileProbeSchema).default({})
}).strict().transform((value, context) => {
  const name = resolveSimfileName(value.name, value.meta, context);
  if (value.dynamics && value.clock.seed.length > DYNAMICS_LIMITS.identifier_code_units) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: `dynamics clock.seed must not exceed ${DYNAMICS_LIMITS.identifier_code_units} code units`,
      path: ["clock", "seed"]
    });
    return z.NEVER;
  }
  return { ...value, name };
});

export type Simfile = z.infer<typeof simfileSchema>;
export type SimfileClock = z.infer<typeof simfileClockSchema>;
export type SimfilePlace = z.infer<typeof simfilePlaceSchema>; export type SimfileRoute = z.infer<typeof simfileRouteSchema>;
export type SimfileGenerator = z.infer<typeof simfileGeneratorSchema>; export type SimfileDynamics = z.infer<typeof simfileDynamicsSchema>;
export type SimfileRule = z.infer<typeof simfileRuleSchema>; export type SimfileLedger = z.infer<typeof simfileLedgerSchema>;
export type SimfileProbe = z.infer<typeof simfileProbeSchema>; export type SimfileRuleAction = z.infer<typeof simfileRuleActionSchema>;
export type SimfileVariable = z.infer<typeof simfileVariableSchema>;
export type SimfileWorldSidecar = z.infer<typeof simfileWorldSidecarSchema>;
