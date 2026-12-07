import { createCanonicalEventEnvelope, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import { engineGrants, isEngineActor } from "../schema/access.js";
import type { ActorSense } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import type { CohortMembers, MemberSetup } from "./cohort-members.js";
import { ActorAgenda, type GoalOutcome } from "./goal-agenda.js";
import { compileGoalSeeker, type CompiledGoalSeeker, type HabitStore } from "./goal-seeker.js";
import { NoticeLog } from "./goal-senses.js";
import { compileGoal } from "./goal-time.js";
import type { ActorObservations, GoAct, Situation } from "./goal-types.js";
import type { PlannerLookup, RoutePlanner } from "./route-planner.js";
import { ledgerSlot, type LedgerSlot, type TripStreams } from "./trip-streams.js";
import type { RuntimeTraceEvent } from "./types.js";

const NOTICE_LOG_LIMIT = 256;

/** One actor with goals, as the engine keeps it: a named actor or a cohort member. */
export interface EngineActor {
  id: string;
  /** Its place in actor order: named actors by id, then members by cohort and index. */
  ordinal: number;
  agenda: ActorAgenda;
  agent: boolean;
  policyId?: string;
  policy?: CompiledGoalSeeker;
  /** The planner its policy asks, with `estimate: planner`. */
  planner?: RoutePlanner;
  /** Answers its policy got in its last decision, by lookup id, so the act that follows one records it. */
  asked: Map<string, PlannerLookup>;
  senses: ReadonlySet<string>;
  /** Sorted granted senses for deterministic observation without re-sorting every wake. */
  sortedSenses: readonly ActorSense[];
  affordances: readonly string[];
  store: HabitStore;
  last: ActorObservations;
  decided: boolean;
  due?: number;
  pending: GoAct[];
  /** Its own acts refused since its last decision. */
  refused: Situation["refused"];
  /** An agent's notices, read by cursor. */
  log?: NoticeLog;
  trip?: { from: string; to: string; key: string; departed: number; prior: number };
  /** How many waypoints of the current walk have already been scored against the agenda. */
  passed: number;
  /** Its part of every goal draw key: its id, or a member's `<cohort seed>:<index>`. */
  drawKey: string;
  member?: MemberSetup;
  /** A member at rest: the place it is in. Members at rest hold no presence, transit or foot state. */
  resting?: string;
  /** The tick it is next woken at, if any. */
  wake: number;
}

const base = (id: string, ordinal: number, agenda: ActorAgenda) => ({
  id, ordinal, agenda, asked: new Map<string, PlannerLookup>(), store: { habit: new Map() }, last: {}, decided: false,
  pending: [], refused: [], passed: 0, drawKey: id, wake: Number.POSITIVE_INFINITY
});

/** Every named actor the engine runs (a mechanical policy, or an agent with a body), in id order. */
export const namedActors = (simfile: Simfile, planners: ReadonlyMap<string, RoutePlanner>): EngineActor[] =>
  Object.keys(simfile.actors ?? {}).sort().flatMap((id, ordinal) => {
    const spec = simfile.actors![id]!;
    if (spec.policy === undefined || !isEngineActor(simfile, id)) return [];
    const grants = engineGrants(simfile, spec);
    const policy = spec.policy === "agent" ? undefined : simfile.policies?.[spec.policy];
    return [{
      ...base(id, ordinal, new ActorAgenda((spec.goals ?? []).map(compileGoal))), agent: spec.policy === "agent",
      ...(policy && { policyId: spec.policy, policy: compileGoalSeeker(policy) }),
      ...(policy?.planner !== undefined && { planner: planners.get(policy.planner) }),
      senses: new Set(grants.senses), sortedSenses: [...grants.senses].sort() as ActorSense[], affordances: grants.affordances,
      ...(spec.policy === "agent" && { log: new NoticeLog(NOTICE_LOG_LIMIT) })
    }];
  });

/** One cohort member, at rest at its start place until it first sets out. */
export const memberActor = (simfile: Simfile, members: CohortMembers, planners: ReadonlyMap<string, RoutePlanner>,
  id: string, ordinal: number): EngineActor => {
  const member = members.setup(id)!;
  const cohort = simfile.cohorts![member.cohort]!;
  const policy = simfile.policies![cohort.policy]!;
  const grants = engineGrants(simfile, cohort);
  return {
    ...base(id, ordinal, new ActorAgenda(members.goals(member.cohort), (goal, day) => members.goalOn(member, goal.index, day), members.agendaLead(member))),
    agent: false, policyId: cohort.policy,
    policy: compileGoalSeeker(policy, { ...(member.margin !== undefined && { margin: member.margin }), ...(member.learn !== undefined && { learn: member.learn }) }),
    ...(policy.planner !== undefined && { planner: planners.get(policy.planner) }),
    senses: new Set(grants.senses), sortedSenses: [...grants.senses].sort() as ActorSense[], affordances: grants.affordances,
    drawKey: member.key, member, resting: member.start
  };
};

/**
 * Actors to wake, by tick: a real due-time queue, so an actor with nothing due costs nothing.
 * An actor sits in one bucket per pending wake; a stale entry (woken earlier) is skipped.
 */
export class WakeQueue {
  private readonly buckets = new Map<number, EngineActor[]>();

  schedule(actor: EngineActor, tick: number): void {
    if (tick >= actor.wake) return;
    actor.wake = tick;
    const bucket = this.buckets.get(tick);
    if (bucket) bucket.push(actor);
    else this.buckets.set(tick, [actor]);
  }

  /** The actors due at `tick`, each once. */
  take(tick: number): EngineActor[] {
    const bucket = this.buckets.get(tick);
    if (!bucket) return [];
    this.buckets.delete(tick);
    const due: EngineActor[] = [];
    for (const actor of bucket) {
      if (actor.wake !== tick) continue;
      actor.wake = Number.POSITIVE_INFINITY;
      due.push(actor);
    }
    return due;
  }
}

export const byOrdinal = (left: EngineActor, right: EngineActor): number => left.ordinal - right.ordinal;

/** Builds a canonical `instrument.answered` event for a cited planner lookup. */
export const buildAnsweredEvent = (
  streams: TripStreams | undefined,
  runId: string, tick: number, simTime: number, seq: number, actor: string, from: string, lookup: PlannerLookup
): { event: RuntimeTraceEvent; slot: LedgerSlot } => {
  const slot = ledgerSlot(streams, actor, "instrument.answered", seq);
  return {
    slot,
    event: createCanonicalEventEnvelope({
      runId, seq: slot.seq, kind: "instrument.answered", simTime, provenance: "mechanical",
      actor, target: lookup.answer.instrument, scope: from,
      payload: {
        instrument: lookup.answer.instrument, lookup: lookup.answer.lookup, snapshot: lookup.answer.snapshot,
        tick, query: lookup.query, answer: lookup.answer
      },
      streamId: slot.stream, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds: [lookup.snapshotEventId]
    }) as RuntimeTraceEvent
  };
};

/** Emits a canonical `goal.met`, `goal.late`, or `goal.missed` outcome event. */
export const emitGoalOutcome = (
  streams: TripStreams | undefined,
  runId: string, tick: number, simTime: number, seq: number, actor: string, outcome: GoalOutcome,
  causes: readonly string[], emit: (event: RuntimeTraceEvent) => void
): number => {
  const slot = ledgerSlot(streams, actor, outcome.kind, seq, outcome.place);
  emit(createCanonicalEventEnvelope({
    runId, seq: slot.seq, kind: outcome.kind, simTime, provenance: "mechanical",
    actor, target: outcome.place, scope: outcome.place,
    payload: {
      goal: outcome.goal, day: outcome.day, place: outcome.place, tick,
      ...(outcome.by !== undefined && { by: outcome.by }),
      ...(outcome.arrived !== undefined && { arrived: outcome.arrived }),
      ...(outcome.minutesLate !== undefined && { minutes_late: outcome.minutesLate })
    },
    streamId: slot.stream, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds: causes
  }) as RuntimeTraceEvent);
  return slot.next;
};
