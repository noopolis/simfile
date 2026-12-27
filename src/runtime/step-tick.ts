import type { DynamicsActionAttempt, DynamicsStepResult } from "../dynamics/types.js";
import type { ComposedDynamics } from "./composed-dynamics.js";
import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID, DEFAULT_PRINCIPAL_ID, type LedgerEventEnvelopeInput } from "../ledger/stable.js";
import type { FidelityLevel } from "../schema/fidelity.js";
import type { ClockRuntime } from "./clock.js";
import type { CoarseEncounters } from "./coarse-encounters.js";
import { transitFootFields } from "./foot-journey.js";
import type { ClearanceWorld } from "./clearance-world.js";
import { resolveClockState } from "./clock.js";
import type { ConditionEventMatch } from "./condition.js";
import { clampAndRound, type RangeSpec } from "./numeric.js";
import { applyGeneratorDraw } from "./generator-draws.js";
import { runRuleActions } from "./rule-actions.js";
import { variableTargetFromActions, type CompiledTraceRuntime, type GeneratorRuntime, type RuleRuntime, type TravelResolver } from "./trace-compile.js";
import type { QueuedWorldAct, RuntimeTraceEvent, RuntimeVariableSample, TransitSample, TransitState, WorldActResult } from "./types.js";
import type { GoalEngine, GoalStepContext } from "./goal-engine.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { ProfileRestTracker } from "./profile-rest.js";
import { publishSnapshots, type RoutePlanner } from "./route-planner.js";
import { applyWorldActsAtTick } from "./world-act.js";
import { boardLine, doorsHeldBy, leaveLine } from "./ride-acts.js";
import { ledgerSlot, type TripStreams } from "./trip-streams.js";
import { occupancyFor, transitFor } from "./tick-sample.js";

export type SimfileEventKind = "clock.sync" | "fidelity.changed" | "navigation.closed" | "navigation.opened" | "presence.arrived" | "presence.left" | "presence.rerouted" | "service.boarded" | "service.alighted" | "rule.fired" | "world.message" | "world.dm" | "world.act" | "marker.seen" | "goal.met" | "goal.late" | "goal.missed" | "instrument.published" | "instrument.answered" | "group.split" | "group.rejoined" | "profile.switched" | "encounter.met" | "encounter.talked" | "encounter.delayed";

export const WORLD_ACTOR = "@world";

/** Shared canonical-envelope constructor for simfile-native trace events. */
export const createTraceEvent = (
  runId: string, seq: number, kind: string, simTime: number, actor: string, target: string, scope: string,
  payload: LedgerEventEnvelopeInput["payload"], causeEventIds: readonly string[] = [], streamId: string = DEFAULT_EMITTER_STREAM_ID
): RuntimeTraceEvent => createCanonicalEventEnvelope({
  runId, seq, kind, simTime, provenance: "mechanical", actor, target, scope, payload, streamId, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds
}) as RuntimeTraceEvent;

const runGenerator = (
  generator: GeneratorRuntime, variables: Record<string, number>, tick: number, simTime: number,
  phase: string | undefined, candidates: readonly ConditionEventMatch[], runSeed: string
): void => {
  const active = generator.when ? generator.when.evaluator.evaluate(generator.when.node, { tick, simTime, phase, variables, eventsAtTick: candidates }) : true;
  if (!active) return;
  if (generator.mode === "set") {
    if (!generator.setExpr) throw new Error(`generator ${generator.id} missing set expression`);
    variables[generator.target] = generator.setExpr.evaluate({ variables, tick, t: simTime });
    return;
  }
  if (generator.mode === "delta") {
    const delta = generator.deltaExpr ? generator.deltaExpr.evaluate({ variables, tick, t: simTime }) : generator.delta ?? 0;
    variables[generator.target] = (variables[generator.target] ?? 0) + delta;
    return;
  }
  if (!generator.draw) throw new Error(`generator ${generator.id} missing draw`);
  applyGeneratorDraw(generator.draw, generator.target, variables, { runSeed, generatorId: generator.id, tick, drawIndex: 0 }, simTime);
};

const runRule = (
  rule: RuleRuntime, tick: number, simTime: number, phase: string | undefined, tickState: Readonly<Record<string, number>>,
  candidates: ConditionEventMatch[], precision: number, ranges: Map<string, RangeSpec>, runId: string, nextSeq: number,
  emitTickEvent: (event: RuntimeTraceEvent) => void, nextVariables: Record<string, number>, clockSyncEventId: string,
  presence: Record<string, string>, transit: Map<string, TransitState>, travel: TravelResolver,
  clearance?: ClearanceWorld, groups?: LinkedGroups, restTracker?: ProfileRestTracker, speech?: ((seq: number) => number)[]
): number => {
  const matches = rule.when.evaluator.evaluate(rule.when.node, { tick, simTime, phase, variables: tickState, eventsAtTick: candidates });

  const shouldFire = rule.fireMode === "once"
    ? matches && !rule.hasFired
    : matches && !rule.previousMatch;

  rule.previousMatch = matches;
  if (!shouldFire) {
    return nextSeq;
  }
  rule.hasFired = true;

  const target = variableTargetFromActions(rule.spec.do);
  const fired = createTraceEvent(runId, nextSeq, "rule.fired", simTime, rule.id, target, target, {
    rule: rule.id,
    tick,
    sim_time: simTime,
    phase,
    ...(rule.variableIds.length > 0 ? { variables: [...rule.variableIds] } : {})
  }, [clockSyncEventId]);
  emitTickEvent(fired);
  candidates.push({ kind: fired.kind, actor: fired.actor, target: fired.target, scope: fired.scope });

  return runRuleActions(
    runId, nextSeq + 1, rule.id, tick, simTime, phase, rule.spec.do, tickState, precision, ranges,
    nextVariables, [fired.event_id], rule.variableIds,
    { presence, transit, travel, clearance, ...(groups && { groups }), ...(restTracker && { restTracker }) },
    emitTickEvent, speech
  );
};

export interface StepSimfileTickContext {
  dynamics?: ComposedDynamics;
  dynamicsActions?: readonly DynamicsActionAttempt[];
  runId: string;
  seed: string;
  precision: number;
  clock: ClockRuntime;
  runtime: CompiledTraceRuntime;
  /** Mutated by spatial mechanics: the current place id for each placed agent.
   * Defaults to the compiled initial presence for Phase 1 callers. */
  presence?: Record<string, string>;
  /** Mutated by spatial mechanics. A transiting agent is absent from
   * `presence` and remains frozen until its explicit arrival tick. */
  transit?: Map<string, TransitState>;
  /** Mutated in place: the run's variable state, before this tick on entry
   * and after this tick on return. */
  state: Record<string, number>;
  /** First seq number to mint for this tick's events. */
  seq: number;
  worldActsForTick?: readonly QueuedWorldAct[];
  worldActResultsByActId: ReadonlyMap<string, WorldActResult>;
  /** Goals, notices and policies of the run's actors, when it has any. */
  goals?: GoalEngine;
  /** The world's route planners, which publish their snapshots each refresh. */
  planners?: ReadonlyMap<string, RoutePlanner>;
  /** The run's crowd streams, when it has cohorts. */
  streams?: TripStreams;
  /** Linked groups coordinator, when the world declares groups or cohort group_size. */
  groups?: LinkedGroups;
  /** Place resting capacity and active profile switch tracker, when declared. */
  restTracker?: ProfileRestTracker;
  /** Execution fidelity for this tick (`full` when omitted). */
  fidelity?: FidelityLevel;
  /** Fidelity tag stamped on telemetry samples when fidelity scheduling is active. */
  fidelityTag?: FidelityLevel;
  /** Transition metadata emitted as `fidelity.changed` right after `clock.sync`. */
  fidelityTransition?: { from: FidelityLevel; to: FidelityLevel; reason: "schedule" | "seek" };
  /** Skip building full sample payloads for discarded intermediate `seek()` ticks. */
  skipSample?: boolean;
  /** For a recorded-only caller, copy and sort only its observable transit rows. */
  retainTransit?: (actor: string) => boolean;
  /** Seeded co-presence encounter tracker active during `coarse` spans. */
  encounters?: CoarseEncounters;
}

export interface StepSimfileTickResult {
  dynamics?: DynamicsStepResult;
  events: RuntimeTraceEvent[];
  sample: RuntimeVariableSample;
  nextSeq: number;
}

/** Advances the world by one tick: clock, acts, spatial movement, generators, derived vars, rules, and policies. */
export const stepSimfileTick = (tick: number, ctx: StepSimfileTickContext): StepSimfileTickResult => {
  const { simTime, phase } = resolveClockState(ctx.clock, tick);
  const presence = ctx.presence ?? ctx.runtime.initialPresence;
  const transit = ctx.transit ?? ctx.runtime.transit;
  const tickEvents: RuntimeTraceEvent[] = [];
  const candidates: ConditionEventMatch[] = [];
  const emitTickEvent = (event: RuntimeTraceEvent): void => {
    tickEvents.push(event);
    candidates.push({ kind: event.kind, actor: event.actor, target: event.target, scope: event.scope });
    if (coarse && ctx.encounters && event.kind === "presence.left") ctx.encounters.onPlaceLeave(event.actor, event.target, tick);
  };

  let seq = ctx.seq;
  const coarse = ctx.fidelity === "coarse";
  if (ctx.streams) ctx.streams.tick = tick;
  const clockSync = createTraceEvent(ctx.runId, seq, "clock.sync", simTime, WORLD_ACTOR, "global", "global", {
    tick,
    sim_time: simTime,
    phase,
    ...(coarse && { fidelity: "coarse" })
  });
  emitTickEvent(clockSync);
  seq += 1;
  if (ctx.fidelityTransition) {
    emitTickEvent(createTraceEvent(ctx.runId, seq++, "fidelity.changed", simTime, WORLD_ACTOR, "global", "global", {
      ...ctx.fidelityTransition,
      tick
    }, [clockSync.event_id]));
  }

  const transitions = ctx.runtime.clearance?.services?.transitions;
  const emitServiceTransitions = (): void => {
    for (const { kind, causes, ...trip } of transitions!.splice(0)) {
      const slot = ledgerSlot(ctx.streams, trip.agent, kind, seq);
      emitTickEvent(createTraceEvent(ctx.runId, slot.seq, kind, simTime, trip.agent, trip.body, trip.stop,
        { ...trip, tick }, causes ?? [clockSync.event_id], slot.stream));
      seq = slot.next;
    }
  };
  const emitLifecycle = (): void => {
    for (const { kind, causes, ...info } of ctx.groups?.transitions.splice(0) ?? []) {
      const slot = ledgerSlot(ctx.streams, info.actor, kind, seq, info.place);
      emitTickEvent(createTraceEvent(ctx.runId, slot.seq, kind, simTime, info.actor, info.group, info.place,
        { group: info.group, leader: info.leader, members: [...info.members], reason: info.reason, tick: info.tick },
        causes ?? [clockSync.event_id], slot.stream));
      seq = slot.next;
    }
    for (const { kind, causes, ...info } of ctx.restTracker?.transitions.splice(0) ?? []) {
      const slot = ledgerSlot(ctx.streams, info.actor, kind, seq, info.place);
      emitTickEvent(createTraceEvent(ctx.runId, slot.seq, kind, simTime, info.actor, info.toProfile, info.place,
        { actor: info.actor, from: info.fromProfile, to: info.toProfile, place: info.place, parked: info.parked, reclaimed: info.reclaimed, tick: info.tick },
        causes ?? [clockSync.event_id], slot.stream));
      seq = slot.next;
    }
  };

  const navigation = ctx.runtime.clearance?.navigation;
  for (const change of navigation?.advance(tick) ?? []) {
    const kind = change.closed ? "navigation.closed" : "navigation.opened";
    emitTickEvent(createTraceEvent(ctx.runId, seq++, kind, simTime, WORLD_ACTOR, change.section, change.section,
      { ...change }, [clockSync.event_id]));
    navigation!.closedBy.set(change.section, tickEvents.at(-1)!.event_id);
  }
  publishSnapshots(ctx.planners, tick, navigation?.closed, (planner, snapshot) => {
    const event = createTraceEvent(ctx.runId, seq++, "instrument.published", simTime, WORLD_ACTOR, planner, "global", { ...snapshot }, [clockSync.event_id]);
    emitTickEvent(event);
    return event.event_id;
  });
  ctx.runtime.clearance?.services?.holdDoors(doorsHeldBy(ctx.worldActsForTick, presence, ctx.runtime.rides));
  if (coarse) ctx.runtime.clearance?.advanceCoarse(tick, transit, simTime);
  else ctx.runtime.clearance?.advance(tick, transit, simTime, presence);
  if (transitions?.length) emitServiceTransitions();
  emitLifecycle();
  const arrivals: { actor: string; place: string; eventId: string; through?: readonly string[] }[] = [];
  const dueArrivals: TransitState[] = [];
  for (const candidate of transit.values()) if (candidate.arrivalTick === tick) dueArrivals.push(candidate);
  dueArrivals.sort((left, right) => left.agent < right.agent ? -1 : left.agent > right.agent ? 1 : 0);
  for (const state of dueArrivals) {
    const arrivalProfile = ctx.restTracker ? (state.profile ?? ctx.runtime.clearance?.profileOf?.(state.agent)?.id) : undefined;
    if (ctx.restTracker && !ctx.restTracker.hasRoom(state.to, arrivalProfile, 1)) {
      state.full = true;
      state.navigation = "full";
      state.arrivalTick = tick + 1;
      continue;
    }
    const placement = !coarse && !state.at ? navigation?.placeFoot(state.agent, state.to) : undefined;
    if (placement === false) {
      state.awaitingPlace = true;
      state.navigation = "crowded";
      state.arrivalTick = tick + 1;
      continue;
    }
    delete state.full;
    ctx.restTracker?.onArrive(state.agent, state.to, arrivalProfile);
    transit.delete(state.agent);
    presence[state.agent] = state.to;
    ctx.encounters?.onPlaceEnter(state.agent, state.to, tick);
    const slot = ledgerSlot(ctx.streams, state.agent, "presence.arrived", seq);
    emitTickEvent(createTraceEvent(ctx.runId, slot.seq, "presence.arrived", simTime, state.agent, state.to, state.to, {
      agent: state.agent,
      place: state.to,
      tick, ...(state.group && { group: state.group }), ...(!coarse && transitFootFields(state)), ...(placement && { at: placement, footPlacement: true }),
      ...(!coarse && state.at && state.motion && { motion: state.motion }),
      ...(state.body && { body: state.body, driver: state.driver, ...(!coarse && { motion: state.motion }) }),
      ...(state.service && { service: state.service, board: state.board, alight: state.alight, ...(!coarse && { motion: state.motion }) })
    }, [clockSync.event_id], slot.stream));
    arrivals.push({ actor: state.agent, place: state.to, eventId: tickEvents.at(-1)!.event_id,
      ...(state.through && { through: state.through.map((mark) => mark.place) }) });
    seq = slot.next;
  }

  if (tick === 0) {
    for (const [agent, place] of Object.entries(presence).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
      emitTickEvent(createTraceEvent(ctx.runId, seq, "presence.arrived", simTime, agent, place, place, {
        agent,
        place,
        tick
      }, [clockSync.event_id]));
      seq += 1;
    }
  }

  const goals = ctx.goals;
  const goalStep: GoalStepContext = { runId: ctx.runId, tick, simTime, clockSyncId: clockSync.event_id, emit: emitTickEvent,
    spatial: { presence, transit, travel: ctx.runtime.travel, clearance: ctx.runtime.clearance, ...(ctx.streams && { streams: ctx.streams }), ...(ctx.groups && { groups: ctx.groups }), ...(ctx.restTracker && { restTracker: ctx.restTracker }) } };
  if (goals) seq = goals.settle(goalStep, seq, arrivals);
  emitLifecycle();

  const tickState: Record<string, number> = { ...ctx.state };
  seq = applyWorldActsAtTick(tick, simTime, ctx.worldActsForTick, tickState, {
    ...(goals && { body: (act, eventId, next) => act.action === "affordance:go" ? goals.go(goalStep, next, act.actor, act.input, [eventId], { act_id: act.act_id })
      : act.action === "affordance:board" ? boardLine(goalStep, next, ctx.runtime.rides, act, [eventId]) : leaveLine(goalStep, next, ctx.runtime.rides, act) }),
    runId: ctx.runId,
    precision: ctx.precision,
    ranges: ctx.runtime.ranges,
    variableScopes: ctx.runtime.variableScopes,
    resultsByActId: ctx.worldActResultsByActId,
    nextSeq: seq,
    emit: emitTickEvent
  });
  // Mechanical acts land after agentic and external ones, in actor id order.
  if (goals) seq = goals.applyDecided(goalStep, seq);
  if (transitions?.length) emitServiceTransitions();
  emitLifecycle();

  for (const generator of ctx.runtime.generators) {
    runGenerator(generator, tickState, tick, simTime, phase, candidates, ctx.seed);
    const range = ctx.runtime.ranges.get(generator.target);
    if (!range) {
      continue;
    }
    tickState[generator.target] = clampAndRound(tickState[generator.target] ?? 0, range, ctx.precision);
  }

  const dynamics = ctx.dynamics?.advance(tick, simTime, occupancyFor(ctx.runtime.placeIds, presence),
    tickState, ctx.runtime.ranges, ctx.precision, ctx.dynamicsActions);
  for (const event of dynamics?.events ?? []) {
    emitTickEvent(createTraceEvent(ctx.runId, seq++, event.kind, simTime, event.source, event.target,
      "global", event.payload, [clockSync.event_id]));
  }

  for (const variableId of ctx.runtime.derivedOrder) {
    const spec = ctx.runtime.derivedExpressions.get(variableId);
    const range = ctx.runtime.ranges.get(variableId);
    if (!spec || !range) {
      continue;
    }
    tickState[variableId] = clampAndRound(spec.expression.evaluate({
      variables: tickState,
      tick,
      t: simTime
    }), range, ctx.precision);
  }

  if (coarse && ctx.encounters) {
    for (const enc of ctx.encounters.evaluateTick(tick, presence, ctx.runtime.clearance?.coarseMovement, transit)) {
      emitTickEvent(createTraceEvent(ctx.runId, seq++, enc.kind, simTime, enc.actors[0], enc.actors[1], enc.location, {
        actors: [...enc.actors], location: enc.location, location_kind: enc.locationKind, fidelity: "coarse", tick,
        ...(enc.delayTicks !== undefined && { delay_ticks: enc.delayTicks }),
        ...(enc.dwellTicks !== undefined && { dwell_ticks: enc.dwellTicks })
      }, [clockSync.event_id]));
    }
  }

  // Composed worlds flush speech after all rules, preserving legacy trace event order elsewhere.
  const speech: ((seq: number) => number)[] | undefined = dynamics ? [] : undefined;
  const nextVariables = { ...tickState };
  for (const rule of ctx.runtime.rules) {
    seq = runRule(
      rule, tick, simTime, phase, tickState, candidates, ctx.precision, ctx.runtime.ranges,
      ctx.runId, seq, emitTickEvent, nextVariables, clockSync.event_id, presence, transit,
      ctx.runtime.travel, ctx.runtime.clearance, ctx.groups, ctx.restTracker, speech
    );
    if (transitions?.length) emitServiceTransitions();
    emitLifecycle();
  }

  if (speech) for (const flush of speech) seq = flush(seq);
  goals?.decide(tick, simTime, presence, transit, coarse);

  for (const [id, value] of Object.entries(nextVariables)) {
    const range = ctx.runtime.ranges.get(id);
    if (!range) {
      continue;
    }
    ctx.state[id] = clampAndRound(value, range, ctx.precision);
  }

  if (ctx.skipSample) {
    return {
      events: tickEvents,
      sample: { ...(ctx.fidelityTag && { fidelity: ctx.fidelityTag }), occupancy: {}, transit: [], phase, sim_time: simTime, tick, variables: {} },
      nextSeq: seq
    };
  }
  if (coarse) ctx.runtime.clearance?.syncCoarse(tick, transit);

  return {
    events: tickEvents,
    ...(dynamics && { dynamics }),
    sample: {
      ...(ctx.fidelityTag !== undefined && { fidelity: ctx.fidelityTag }),
      ...(navigation && { closedSections: [...navigation.closed].sort() }),
      occupancy: occupancyFor(ctx.runtime.placeIds, presence),
      transit: transitFor(tick, transit, ctx.retainTransit, ctx.runtime.services),
      ...(ctx.runtime.clearance && (ctx.runtime.clearance.hasProfiles || coarse) && { flows: ctx.runtime.clearance.flows(transit) }),
      ...(ctx.runtime.clearance && { bodies: ctx.runtime.clearance.sample() }),
      phase,
      sim_time: simTime,
      tick,
      variables: { ...ctx.state }
    },
    nextSeq: seq
  };
};
