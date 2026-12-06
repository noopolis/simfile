import { z } from "zod";

import { parseDurationSeconds } from "../kernel/duration.js";

/** Closed set of supported simulation fidelity levels in Simfile 0.2. */
export const FIDELITY_LEVELS = ["full", "coarse"] as const;
export type FidelityLevel = (typeof FIDELITY_LEVELS)[number];

/** Closed set of coarse-span co-presence encounter event kinds. */
export const ENCOUNTER_KINDS = ["met", "talked", "delayed"] as const;
export type EncounterKind = (typeof ENCOUNTER_KINDS)[number];

const durationSchema = z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:ms|s|m|h|d|w)$/u, {
  message: "expected duration string (e.g. 1m, 15m, 30s)"
});

const spanClockFromSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, {
  message: "expected HH:MM clock-of-day string (00:00 to 23:59)"
});

const spanClockToSchema = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/u, {
  message: "expected HH:MM clock-of-day string (00:00 to 24:00)"
});

const clockSeconds = (value: string): number => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours! * 3600 + minutes! * 60;
};

/** One declared temporal fidelity span using either clock-of-day strings or tick bounds. */
export const simfileFidelitySpanSchema = z.union([
  z.object({
    from: spanClockFromSchema,
    to: spanClockToSchema,
    level: z.enum(FIDELITY_LEVELS)
  }).strict().superRefine((span, context) => {
    if (clockSeconds(span.from) >= clockSeconds(span.to)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: `fidelity span to (${span.to}) must be after from (${span.from})`
      });
    }
  }),
  z.object({
    from: z.number().int().nonnegative(),
    to: z.number().int().positive(),
    level: z.enum(FIDELITY_LEVELS)
  }).strict().superRefine((span, context) => {
    if (span.from >= span.to) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["to"],
        message: `fidelity span to (${span.to}) must be greater than from (${span.from})`
      });
    }
  })
]);

/** Default co-presence encounter parameters for coarse spans. */
export const DEFAULT_ENCOUNTERS = Object.freeze({
  window: "1m",
  place_rate: 0.12,
  link_rate: 0.04,
  cooldown: "15m",
  kinds: ["met", "talked", "delayed"] as readonly EncounterKind[]
});

/** Configuration for seeded co-presence encounters during coarse spans. */
export const simfileEncountersSchema = z.object({
  window: durationSchema.default(DEFAULT_ENCOUNTERS.window),
  place_rate: z.number().min(0).max(1).default(DEFAULT_ENCOUNTERS.place_rate),
  link_rate: z.number().min(0).max(1).default(DEFAULT_ENCOUNTERS.link_rate),
  cooldown: durationSchema.default(DEFAULT_ENCOUNTERS.cooldown),
  kinds: z.array(z.enum(ENCOUNTER_KINDS)).min(1).default([...DEFAULT_ENCOUNTERS.kinds])
}).strict().superRefine((value, context) => {
  if (parseDurationSeconds(value.window) <= 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["window"],
      message: "encounters.window must be greater than zero"
    });
  }
  if (parseDurationSeconds(value.cooldown) < 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["cooldown"],
      message: "encounters.cooldown must be non-negative"
    });
  }
  if (new Set(value.kinds).size !== value.kinds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["kinds"],
      message: "encounters.kinds must not contain duplicates"
    });
  }
});

/** Top-level `fidelity` block in Simfile 0.2. Omitted means `full` everywhere. */
export const simfileFidelitySchema = z.object({
  default: z.enum(FIDELITY_LEVELS).default("full"),
  spans: z.array(simfileFidelitySpanSchema).default([]),
  encounters: simfileEncountersSchema.optional()
}).strict();

export type SimfileFidelitySpan = z.infer<typeof simfileFidelitySpanSchema>;
export type SimfileEncounters = z.infer<typeof simfileEncountersSchema>;
export type SimfileFidelity = z.infer<typeof simfileFidelitySchema>;

/** Resolved half-open tick span `[from_tick, to_tick)` recorded in manifests and CLI overrides. */
export interface FidelityTickSpan {
  from_tick: number;
  to_tick: number;
  level: FidelityLevel;
}

const OVERRIDE_ENTRY = /^([0-9]+)\.\.([0-9]+)=(full|coarse)$/u;

/** Parses `--fidelity 0..720=coarse,720..1440=full` into validated non-overlapping tick spans. */
export const parseFidelityOverrideSpec = (raw: string): FidelityTickSpan[] => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TypeError("Invalid value for --fidelity: expected <from>..<to>=<level> entries");
  }
  const spans: FidelityTickSpan[] = [];
  for (const part of trimmed.split(",")) {
    const entry = part.trim();
    const match = OVERRIDE_ENTRY.exec(entry);
    if (!match) {
      throw new TypeError(`Invalid --fidelity span ${JSON.stringify(entry)}; expected <from>..<to>=full|coarse`);
    }
    const from_tick = Number(match[1]);
    const to_tick = Number(match[2]);
    const level = match[3] as FidelityLevel;
    if (!Number.isSafeInteger(from_tick) || !Number.isSafeInteger(to_tick) || from_tick >= to_tick) {
      throw new TypeError(`Invalid --fidelity range ${entry}: start tick must be less than end tick`);
    }
    spans.push({ from_tick, to_tick, level });
  }
  const sorted = [...spans].sort((a, b) => a.from_tick - b.from_tick || a.to_tick - b.to_tick);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.from_tick < sorted[i - 1]!.to_tick) {
      throw new TypeError(
        `Overlapping --fidelity spans ${sorted[i - 1]!.from_tick}..${sorted[i - 1]!.to_tick} and ${sorted[i]!.from_tick}..${sorted[i]!.to_tick}`
      );
    }
  }
  return sorted;
};

/** Formats tick spans into the canonical CLI `--fidelity` string. */
export const formatFidelitySchedule = (spans: readonly FidelityTickSpan[]): string =>
  spans.map((span) => `${span.from_tick}..${span.to_tick}=${span.level}`).join(",");
