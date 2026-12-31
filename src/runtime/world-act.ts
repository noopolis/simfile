import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID } from "../ledger/stable.js";
import type { RangeSpec } from "./numeric.js";
import { clampAndRound } from "./numeric.js";
import type { BodyAttempt } from "./ride-acts.js";
import { throughEntrySchema, throughPlace } from "../schema/goals.js";
import { DERIVED_WALK } from "./goal-types.js";
import type { QueuedBodyAct, QueuedWorldAct, RuntimeTraceEvent, WorldActResult, WorldActRejectionCode } from "./types.js";

/** Simfile's single generic act kind. Its only action is `variable:set`. */
export const WORLD_ACT_KIND = "world.act" as const;

const MAX_ACT_ID_LENGTH = 128;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * Malformed acts (missing fields, unknown action, non-numeric value) are
 * transport/schema errors — rejected before ingestion, not surfaced as a
 * `WorldActResult` rejection code.
 */
const assertWellFormedQueuedWorldAct = (act: QueuedWorldAct): void => {
  if (!Number.isInteger(act.at_tick) || act.at_tick < 0) {
    throw new Error(`world.act at_tick must be a non-negative integer: ${String(act.at_tick)}`);
  }
  if (!isNonEmptyString(act.act_id) || act.act_id.length > MAX_ACT_ID_LENGTH) {
    throw new Error("world.act act_id must be a non-empty string of at most 128 characters");
  }
  if (act.action === "affordance:go" || act.action === "affordance:board" || act.action === "affordance:leave") {
    const input = act.input as unknown;
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new Error(`world.act ${act.action} needs an input object for act ${act.act_id}`);
    }
    const named = input as Record<string, unknown>;
    const needed = act.action === "affordance:go" ? "to" : act.action === "affordance:board" ? "line" : undefined;
    if (needed !== undefined && !isNonEmptyString(named[needed])) {
      throw new Error(`world.act ${act.action} needs an input with a non-empty ${needed} for act ${act.act_id}`);
    }
    const optional = act.action === "affordance:go" ? ["route", "mode", "lookup"] : act.action === "affordance:board" ? ["stop"] : ["to"];
    if (optional.some((key) => named[key] !== undefined && !isNonEmptyString(named[key]))) {
      throw new Error(`world.act ${act.action} ${optional.join(", ")} must be non-empty strings for act ${act.act_id}`);
    }
  } else if (act.action !== "variable:set") {
    throw new Error(`world.act action must be variable:set, affordance:go, affordance:board or affordance:leave, got ${String((act as { action: unknown }).action)}`);
  } else if (!isNonEmptyString(act.variable)) {
    throw new Error("world.act variable must be a non-empty string");
  } else if (typeof act.value !== "number") {
    throw new Error(`world.act value must be numeric for act ${act.act_id}`);
  }
  if (!isNonEmptyString(act.actor)) {
    throw new Error("world.act actor must be a non-empty string");
  }
  if (!isNonEmptyString(act.principal_id)) {
    throw new Error("world.act principal_id must be a non-empty string");
  }
  if (act.cause_event_ids !== undefined) {
    if (!Array.isArray(act.cause_event_ids) || act.cause_event_ids.some((id) => !isNonEmptyString(id))) {
      throw new Error("world.act cause_event_ids must be an array of non-empty strings");
    }
  }
};

/** What a body act is checked against: who may go, board or leave, the places, the declared routes and lines. */
export interface GoActAuthority {
  mayGo(actor: string, affordance?: string): boolean;
  places: ReadonlySet<string>;
  /** Each service line's stops. */
  lines?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Whether a way id reaches this place: a declared route that does, or the derived walk. */
  routeReaches(route: string, to: string): boolean | undefined;
  /** Whether a lookup id names a planner this actor is granted. */
  mayCite(actor: string, lookup: string): boolean;
}

/** The keys a `go` input takes. */
const GO_INPUT_KEYS: ReadonlySet<string> = new Set(["to", "route", "mode", "lookup", "query", "through", "replan", "group", "with"]);
const GO_GROUP_MODES: ReadonlySet<string> = new Set(["together", "split", "rejoin"]);

export interface WorldActValidationContext {
  ticks: number;
  go?: GoActAuthority;
  ranges: ReadonlyMap<string, RangeSpec>;
  variableFedBy: ReadonlyMap<string, string>;
  seenActIds: Set<string>;
  /** Live sessions only: the first tick not yet stepped. An act addressed to
   * an already sealed tick is `run_closed`, exactly like one past the run's
   * end. Omitted by batch ingestion, where no tick has been stepped yet. */
  openTick?: number;
}

/**
 * Ingestion order (exact, per the act protocol):
 * 1. dedup (act_id registers on first ingestion regardless of outcome)
 * 2. run_closed (at_tick >= options.ticks, or a live at_tick already sealed)
 * 3. unknown_variable
 * 4. not_authorized (no fed_by, or fed_by !== actor)
 * 5. not_finite / out_of_range (reject, never clamp)
 */
export const validateWorldAct = (
  act: QueuedWorldAct,
  ctx: WorldActValidationContext
): WorldActRejectionCode | undefined => {
  if (ctx.seenActIds.has(act.act_id)) {
    return "duplicate";
  }
  ctx.seenActIds.add(act.act_id);

  if (act.at_tick >= ctx.ticks || act.at_tick < (ctx.openTick ?? 0)) {
    return "run_closed";
  }

  if (act.action === "affordance:board" || act.action === "affordance:leave") {
    if (!ctx.go?.mayGo(act.actor, act.action)) return "not_authorized";
    const keys = act.action === "affordance:board" ? ["line", "stop"] : ["to"];
    if (Object.keys(act.input).some((key) => !keys.includes(key))) return "invalid_input";
    if (act.action === "affordance:leave") return act.input.to === undefined || ctx.go.places.has(act.input.to) ? undefined : "unknown_place";
    const stops = ctx.go.lines?.get(act.input.line);
    if (!stops) return "unknown_line";
    return act.input.stop === undefined || stops.has(act.input.stop) ? undefined : "unknown_stop";
  }

  if (act.action === "affordance:go") {
    if (!ctx.go?.mayGo(act.actor)) return "not_authorized";
    if (Object.keys(act.input).some((key) => !GO_INPUT_KEYS.has(key))) return "invalid_input";
    const companions = act.input.with;
    if (companions !== undefined && (!Array.isArray(companions) || !companions.length ||
      Array.from(companions).some(id => typeof id !== "string" || !id.trim()))) return "invalid_input";
    if (act.input.replan !== undefined && act.input.replan !== true) return "invalid_input";
    if (act.input.group !== undefined && (typeof act.input.group !== "string" || !GO_GROUP_MODES.has(act.input.group))) return "invalid_input";
    const through = act.input.through;
    if (through !== undefined && (!Array.isArray(through) || through.length === 0 || through.some((entry) => !throughEntrySchema.safeParse(entry).success))) return "invalid_input";
    if (!ctx.go.places.has(act.input.to) || (through ?? []).some((entry) => !ctx.go!.places.has(throughPlace(entry)))) return "unknown_place";
    // Waypoints are walked: a declared route passes none.
    if (through !== undefined && act.input.route !== undefined && act.input.route !== DERIVED_WALK) return "unknown_route";
    if (act.input.route !== undefined && !ctx.go.routeReaches(act.input.route, act.input.to)) return "unknown_route";
    // A lookup is cited with the canonical query it answered, and only from a planner the agent is granted.
    const { lookup, query } = act.input;
    if ((lookup === undefined) !== (query === undefined) || (query !== undefined && (typeof query !== "object" || query === null || Array.isArray(query)))
      || (lookup !== undefined && !ctx.go.mayCite(act.actor, lookup))) return "invalid_input";
    return undefined;
  }

  const range = ctx.ranges.get(act.variable);
  if (!range) {
    return "unknown_variable";
  }

  const fedBy = ctx.variableFedBy.get(act.variable);
  if (fedBy === undefined || fedBy !== act.actor) {
    return "not_authorized";
  }

  if (!Number.isFinite(act.value)) {
    return "not_finite";
  }

  if (act.value < range.min || act.value > range.max) {
    return "out_of_range";
  }

  return undefined;
};

export interface WorldActIngestion {
  /** Every queued act's result, in original submission (ingress) order. Objects are shared with `resultsByActId` and get their `event_id` filled in as accepted acts are applied. */
  results: WorldActResult[];
  resultsByActId: Map<string, WorldActResult>;
  /** Accepted acts grouped by `at_tick`, preserving ingress order (last write wins on apply). */
  queueByTick: Map<number, QueuedWorldAct[]>;
}

export interface WorldActIngestContext {
  ticks: number;
  go?: GoActAuthority;
  ranges: ReadonlyMap<string, RangeSpec>;
  variableFedBy: ReadonlyMap<string, string>;
}

/** One run's act ledger: a single dedup set and queue that outlive any one
 * submission, so an `act_id` stays idempotent across ticks. */
export interface WorldActIngestor extends WorldActIngestion {
  /** Validates one submission in ingress order and returns its results (the
   * same shared objects appended to `results`). `openTick` is the first tick
   * a live session has not stepped yet. */
  ingest(acts: readonly QueuedWorldAct[], openTick?: number): WorldActResult[];
}

export const createWorldActIngestor = (ctx: WorldActIngestContext): WorldActIngestor => {
  const seenActIds = new Set<string>();
  const results: WorldActResult[] = [];
  const resultsByActId = new Map<string, WorldActResult>();
  const queueByTick = new Map<number, QueuedWorldAct[]>();

  const ingest = (acts: readonly QueuedWorldAct[], openTick?: number): WorldActResult[] => {
    for (const act of acts) {
      assertWellFormedQueuedWorldAct(act);
    }
    const submitted: WorldActResult[] = [];
    for (const act of acts) {
      const code = validateWorldAct(act, {
        ticks: ctx.ticks,
        ranges: ctx.ranges,
        variableFedBy: ctx.variableFedBy,
        go: ctx.go,
        seenActIds,
        openTick
      });

      const result: WorldActResult = code
        ? { accepted: false, act_id: act.act_id, code }
        : { accepted: true, act_id: act.act_id, apply_tick: act.at_tick };

      results.push(result);
      submitted.push(result);
      // A refused duplicate must not displace the first submission's result:
      // the accepted act still has to receive its event_id when it applies.
      if (code !== "duplicate") {
        resultsByActId.set(act.act_id, result);
      }

      if (!code) {
        const queued = queueByTick.get(act.at_tick) ?? [];
        queued.push(act);
        queueByTick.set(act.at_tick, queued);
      }
    }
    return submitted;
  };

  return { results, resultsByActId, queueByTick, ingest };
};

/**
 * Validates every queued act up front (all inputs the checks depend on —
 * declared ranges, declared fed_by, total tick count — are static for a run),
 * without minting any ledger events yet. Accepted acts are grouped by their
 * `at_tick` for `applyWorldActsAtTick` to apply and mint during the trace loop.
 */
export const ingestWorldActs = (
  acts: readonly QueuedWorldAct[],
  ctx: WorldActIngestContext
): WorldActIngestion => {
  const ingestor = createWorldActIngestor(ctx);
  ingestor.ingest(acts);
  return { results: ingestor.results, resultsByActId: ingestor.resultsByActId, queueByTick: ingestor.queueByTick };
};

export interface ApplyWorldActsContext {
  runId: string;
  precision: number;
  ranges: ReadonlyMap<string, RangeSpec>;
  variableScopes: ReadonlyMap<string, string>;
  resultsByActId: ReadonlyMap<string, WorldActResult>;
  nextSeq: number;
  emit: (event: RuntimeTraceEvent) => void;
  /** Tries a body act (go, board, leave); its events cite the act's event and come back unemitted. */
  body?: (act: QueuedBodyAct, eventId: string, seq: number) => BodyAttempt;
}

/**
 * Applies every accepted act queued for this tick, in ingress order (last
 * write wins on shared var/tick). Called at the START of tick processing,
 * after that tick's clock.sync and before generators/derived/rules, so the
 * write lands in `tickState` and the minted event is visible to same-tick
 * `event: world.act` conditions and rules.
 */
export const applyWorldActsAtTick = (
  tick: number,
  simTime: number,
  queuedForTick: readonly QueuedWorldAct[] | undefined,
  tickState: Record<string, number>,
  ctx: ApplyWorldActsContext
): number => {
  if (!queuedForTick || queuedForTick.length === 0) {
    return ctx.nextSeq;
  }

  let seq = ctx.nextSeq;
  for (const act of queuedForTick) {
    if (act.action !== "variable:set") {
      // A go targets its place, a boarding its line, a leaving the rider itself.
      const target = act.action === "affordance:go" ? act.input.to : act.action === "affordance:board" ? act.input.line : act.actor;
      const event = createCanonicalEventEnvelope({
        runId: ctx.runId, seq, kind: WORLD_ACT_KIND, simTime, provenance: "agentic", actor: act.actor,
        target, scope: target,
        payload: { sim_time: simTime, provenance: "agentic" as const, actor: act.actor, target, scope: target,
          act_id: act.act_id, action: act.action, value: { ...act.input } },
        streamId: DEFAULT_EMITTER_STREAM_ID, principalId: act.principal_id, causeEventIds: act.cause_event_ids ?? []
      }) as RuntimeTraceEvent;
      const result = ctx.resultsByActId.get(act.act_id);
      const attempt: BodyAttempt = ctx.body ? ctx.body(act, event.event_id, seq + 1) : { code: "no_way" };
      // A go that cannot start is refused at its tick, like any other act refusal: no event.
      if (attempt.code) {
        if (result) Object.assign(result, { accepted: false, code: attempt.code, apply_tick: tick });
        continue;
      }
      ctx.emit(event);
      attempt.events.forEach(ctx.emit);
      if (result) Object.assign(result, { event_id: event.event_id, apply_tick: tick, ...(attempt.warning && { warning: attempt.warning }) });
      seq = attempt.seq;
      continue;
    }
    const range = ctx.ranges.get(act.variable);
    if (!range) {
      throw new Error(`world.act references unknown variable ${act.variable}`);
    }
    tickState[act.variable] = clampAndRound(act.value, range, ctx.precision);

    const scope = ctx.variableScopes.get(act.variable) ?? "global";
    const payload = {
      sim_time: simTime,
      provenance: "agentic" as const,
      actor: act.actor,
      target: act.variable,
      scope,
      act_id: act.act_id,
      action: act.action,
      value: act.value
    };

    const event = createCanonicalEventEnvelope({
      runId: ctx.runId,
      seq,
      kind: WORLD_ACT_KIND,
      simTime,
      provenance: "agentic",
      actor: act.actor,
      target: act.variable,
      scope,
      payload,
      streamId: DEFAULT_EMITTER_STREAM_ID,
      principalId: act.principal_id,
      causeEventIds: act.cause_event_ids ?? []
    }) as RuntimeTraceEvent;

    ctx.emit(event);

    const result = ctx.resultsByActId.get(act.act_id);
    if (result) {
      result.event_id = event.event_id;
      result.apply_tick = tick;
    }

    seq += 1;
  }

  return seq;
};
