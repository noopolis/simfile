import { drawUnitForKey } from "../kernel/stochastic.js";
import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import { ACTOR_SENSES, type ActorSense } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import { ActorAgenda, type GoalOutcome } from "./goal-agenda.js";
import { compileGoalSeeker, decideGoalSeeker, habitKey, learnHabit, type CompiledGoalSeeker, type HabitStore, type PublicMap } from "./goal-seeker.js";
import { deriveNotices, NoticeLog, observeHere } from "./goal-senses.js";
import { compileGoal, dayOf } from "./goal-time.js";
import type { ActorObservations, GoAct, GoInput, GoRefusal, Situation } from "./goal-types.js";
import { departParty, type SpatialActionContext } from "./rule-actions.js";
import type { TravelOptions } from "./trace-compile.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";

const NOTICE_LOG_LIMIT = 256;

interface EngineActor {
  id: string;
  agenda: ActorAgenda;
  agent: boolean;
  policyId?: string;
  policy?: CompiledGoalSeeker;
  senses: ReadonlySet<string>;
  affordances: readonly string[];
  store: HabitStore;
  last: ActorObservations;
  decided: boolean;
  due?: number;
  pending: GoAct[];
  /** Its own acts refused since its last decision. */
  refused: Situation["refused"];
  /** An agent's notices, read by cursor. */
  log: NoticeLog;
  trip?: { from: string; to: string; key: string; departed: number; prior: number };
}

/** What one tick lends the engine to move actors and mint events. */
export interface GoalStepContext {
  runId: string;
  tick: number;
  simTime: number;
  clockSyncId: string;
  spatial: SpatialActionContext;
  emit: (event: RuntimeTraceEvent) => void;
}

/** A `go` that set off (its events, not yet emitted) or why it could not. */
export type GoAttempt = { seq: number; events: RuntimeTraceEvent[]; code?: undefined } | { code: GoRefusal };

export type ObserveResult =
  | { ok: true; observation: NonNullable<ActorObservations[ActorSense]> | null }
  | { ok: false; code: "unknown_actor" | "unknown_sense" | "not_granted" };

/**
 * Goals, notices and policies for every actor with goals. Each tick it settles arrivals,
 * openings and give-ups; mechanical policies decide from the sealed state at the end of a
 * tick and their acts land at the next tick after agentic acts, in actor id order. Agents
 * read the same senses and notices and act through `world_act`.
 */
export class GoalEngine {
  private readonly actors = new Map<string, EngineActor>();

  constructor(simfile: Simfile, private readonly travelOptions: TravelOptions, private readonly seed: string,
    private readonly secondsPerTick: number) {
    for (const id of Object.keys(simfile.actors ?? {}).sort()) {
      const spec = simfile.actors![id]!;
      if (spec.policy === undefined) continue;
      const policy = spec.policy === "agent" ? undefined : simfile.policies?.[spec.policy];
      this.actors.set(id, {
        id, agenda: new ActorAgenda((spec.goals ?? []).map(compileGoal)), agent: spec.policy === "agent",
        ...(policy && { policyId: spec.policy, policy: compileGoalSeeker(policy) }),
        senses: new Set(spec.grants?.senses ?? []), affordances: spec.grants?.affordances ?? [],
        store: { habit: new Map() }, last: {}, decided: false, pending: [], refused: [], log: new NoticeLog(NOTICE_LOG_LIMIT)
      });
    }
  }

  get size(): number {
    return this.actors.size;
  }

  /** Whether an external `go` act from this actor is allowed: an agent granted `affordance:go`. */
  mayGo(actor: string): boolean {
    const entry = this.actors.get(actor);
    return !!entry?.agent && entry.affordances.includes("affordance:go");
  }

  /** Arrivals close the goals they reach; then goals open and give up on the clock. */
  settle(ctx: GoalStepContext, seq: number, arrivals: readonly { actor: string; place: string; eventId: string }[]): number {
    for (const arrival of arrivals) {
      const actor = this.actors.get(arrival.actor);
      if (!actor) continue;
      if (actor.trip?.to === arrival.place && actor.policy)
        learnHabit(actor.store, habitKey(actor.trip.from, actor.trip.to, actor.trip.key), actor.trip.prior, ctx.tick - actor.trip.departed, actor.policy.learn);
      delete actor.trip;
      const outcome = actor.agenda.arrive(arrival.place, ctx.simTime);
      if (outcome) seq = this.emitOutcome(ctx, seq, actor.id, outcome, [arrival.eventId]);
    }
    for (const actor of this.actors.values())
      for (const outcome of actor.agenda.advance(ctx.simTime, ctx.spatial.presence[actor.id]))
        seq = this.emitOutcome(ctx, seq, actor.id, outcome, [ctx.clockSyncId]);
    return seq;
  }

  /**
   * Lowers a `go` onto the one movement path: the way named in `route` (a declared route id,
   * or `walk` for the derived walk), else the first way of `mode`, else the first way the map
   * offers. Its events come back unemitted so an agent's act can be ledgered before them;
   * a `go` that cannot start changes nothing and says why.
   */
  go(ctx: GoalStepContext, seq: number, actorId: string, input: GoInput, causes: readonly string[], extra?: Record<string, unknown>): GoAttempt {
    const from = ctx.spatial.presence[actorId];
    if (from === undefined) return { code: ctx.spatial.transit.has(actorId) ? "already_travelling" : "no_way" };
    if (from === input.to) return { code: "already_there" };
    const options = this.travelOptions([actorId], from, input.to);
    const picked = input.route !== undefined ? options.find((entry) => entry.option.key === input.route)
      : input.mode !== undefined ? options.find((entry) => entry.option.mode === input.mode) : options[0];
    if (!picked) return { code: input.mode !== undefined && input.route === undefined && options.length > 0 ? "unknown_mode" : "no_way" };
    const events: RuntimeTraceEvent[] = [];
    const result = departParty(ctx.runId, seq, ctx.tick, ctx.simTime,
      { riders: [actorId], to: input.to, named: input.route !== undefined, travel: picked.travel, extra }, causes, ctx.spatial, (event) => events.push(event));
    if (!result.departed) return { code: "no_way" };
    const actor = this.actors.get(actorId);
    if (actor) actor.trip = { from, to: input.to, key: picked.option.key, departed: ctx.tick, prior: picked.option.ticks };
    return { seq: result.seq, events };
  }

  /** Mechanical acts decided at the end of the last tick, in actor id order. A refused act is told back at the next decision. */
  applyDecided(ctx: GoalStepContext, seq: number): number {
    for (const actor of this.actors.values()) {
      for (const act of actor.pending.splice(0)) {
        const attempt = this.go(ctx, seq, actor.id, act.input, [ctx.clockSyncId], { policy: actor.policyId });
        if (attempt.code) {
          actor.refused.push({ input: act.input, code: attempt.code });
          actor.due = ctx.tick;
          continue;
        }
        attempt.events.forEach(ctx.emit);
        seq = attempt.seq;
      }
    }
    return seq;
  }

  /** Reads every actor's granted senses at the end of a tick, queues notices, and asks mechanical policies. */
  decide(tick: number, simTime: number, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>): void {
    const now = { tick, sim_time: simTime, day: dayOf(simTime) };
    for (const actor of this.actors.values()) {
      const senses = this.readAll(actor, presence, transit);
      const notices = deriveNotices(actor.last, senses);
      actor.last = senses;
      if (actor.agent) {
        actor.log.push(notices);
        continue;
      }
      const due = actor.due !== undefined && actor.due <= tick;
      if (actor.decided && !due && notices.length === 0) continue;
      const map: PublicMap = { secondsPerTick: this.secondsPerTick, options: (from, to) => this.travelOptions([actor.id], from, to).map((entry) => entry.option) };
      const draw = (key: string) => drawUnitForKey(`${this.seed.trim()}:goal:${actor.id}:${key}`);
      const refused = actor.refused.splice(0);
      const decision = decideGoalSeeker(actor.policy!, map, { now, senses, notices, due, refused, affordances: actor.affordances }, actor.store, draw);
      actor.decided = true;
      actor.pending = decision.acts;
      actor.due = decision.next;
    }
  }

  /** One sense of one actor, refused unless it is granted. An agent's agenda carries its notices after `since`. */
  observe(actorId: string, sense: string, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>, since?: number): ObserveResult {
    const actor = this.actors.get(actorId);
    if (!actor) return { ok: false, code: "unknown_actor" };
    if (!(ACTOR_SENSES as readonly string[]).includes(sense)) return { ok: false, code: "unknown_sense" };
    if (!actor.senses.has(sense)) return { ok: false, code: "not_granted" };
    const observation = this.read(actor, sense as ActorSense, presence, transit);
    if (sense === "sense:agenda" && actor.agent) return { ok: true, observation: { ...observation as object, ...actor.log.read(since) } as NonNullable<ActorObservations[ActorSense]> };
    return { ok: true, observation: observation ?? null };
  }

  private readAll(actor: EngineActor, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>): ActorObservations {
    const senses: ActorObservations = {};
    for (const sense of ACTOR_SENSES) {
      if (!actor.senses.has(sense)) continue;
      const observation = this.read(actor, sense, presence, transit);
      if (observation) Object.assign(senses, { [sense]: observation });
    }
    return senses;
  }

  private read(actor: EngineActor, sense: ActorSense, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>) {
    return sense === "sense:agenda" ? actor.agenda.observe() : observeHere(actor.id, presence, transit);
  }

  private emitOutcome(ctx: GoalStepContext, seq: number, actor: string, outcome: GoalOutcome, causes: readonly string[]): number {
    ctx.emit(createCanonicalEventEnvelope({
      runId: ctx.runId, seq, kind: outcome.kind, simTime: ctx.simTime, provenance: "mechanical",
      actor, target: outcome.place, scope: outcome.place,
      payload: {
        goal: outcome.goal, day: outcome.day, place: outcome.place, tick: ctx.tick,
        ...(outcome.by !== undefined && { by: outcome.by }),
        ...(outcome.arrived !== undefined && { arrived: outcome.arrived }),
        ...(outcome.minutesLate !== undefined && { minutes_late: outcome.minutesLate })
      },
      streamId: DEFAULT_EMITTER_STREAM_ID, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds: causes
    }) as RuntimeTraceEvent);
    return seq + 1;
  }
}
