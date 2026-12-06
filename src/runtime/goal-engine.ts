import { drawUnitForKey } from "../kernel/stochastic.js";
import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import { ACTOR_SENSES, INSTRUMENT_SENSE_PREFIX, type ActorSense } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import { ActorAgenda, type GoalOutcome } from "./goal-agenda.js";
import { compileGoalSeeker, decideGoalSeeker, habitKey, habitWay, learnHabit, type CompiledGoalSeeker, type HabitStore, type PlannerAccess, type PublicMap } from "./goal-seeker.js";
import { deriveNotices, NoticeLog, observeHere } from "./goal-senses.js";
import { compileGoal, dayOf } from "./goal-time.js";
import { DERIVED_WALK, type ActorObservations, type GoAct, type GoInput, type GoRefusal, type Situation } from "./goal-types.js";
import { departParty, type SpatialActionContext } from "./rule-actions.js";
import type { DerivedWalking } from "./derived-walk.js";
import { rerouteOnFoot } from "./replan.js";
import type { PlannerLookup, RoutePlanner } from "./route-planner.js";
import type { TravelOptions } from "./trace-compile.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";

const NOTICE_LOG_LIMIT = 256;

interface EngineActor {
  id: string;
  agenda: ActorAgenda;
  agent: boolean;
  policyId?: string;
  policy?: CompiledGoalSeeker;
  /** The planner its policy asks, with `estimate: planner`. */
  planner?: RoutePlanner;
  /** Answers its policy got in its last decision, by lookup id, so the act that follows one records it. */
  asked: Map<string, PlannerLookup>;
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

/** Why a lookup a `go` cites was not recorded; the go still moves, without the cause. */
export type LookupWarning = "lookup_expired";

/** A `go` that set off (its events, not yet emitted) or why it could not. */
export type GoAttempt = { seq: number; events: RuntimeTraceEvent[]; code?: undefined; warning?: LookupWarning } | { code: GoRefusal };

export type ObserveResult =
  | { ok: true; observation: NonNullable<ActorObservations[ActorSense]> | null }
  | { ok: false; code: "unknown_actor" | "unknown_sense" | "not_granted" | "invalid_input" };

/**
 * Goals, notices and policies for every actor with goals. Each tick it settles arrivals,
 * openings and give-ups; mechanical policies decide from the sealed state at the end of a
 * tick and their acts land at the next tick after agentic acts, in actor id order. Agents
 * read the same senses and notices and act through `world_act`.
 */
export class GoalEngine {
  private readonly actors = new Map<string, EngineActor>();

  private readonly modes: readonly string[];

  constructor(simfile: Simfile, private readonly travelOptions: TravelOptions, private readonly seed: string,
    private readonly secondsPerTick: number, private readonly planners: ReadonlyMap<string, RoutePlanner> = new Map(),
    private readonly derived?: DerivedWalking) {
    this.modes = [...new Set(["walk", ...Object.values(simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])])].sort();
    for (const id of Object.keys(simfile.actors ?? {}).sort()) {
      const spec = simfile.actors![id]!;
      if (spec.policy === undefined) continue;
      const policy = spec.policy === "agent" ? undefined : simfile.policies?.[spec.policy];
      this.actors.set(id, {
        id, agenda: new ActorAgenda((spec.goals ?? []).map(compileGoal)), agent: spec.policy === "agent",
        ...(policy && { policyId: spec.policy, policy: compileGoalSeeker(policy) }),
        ...(policy?.planner !== undefined && { planner: planners.get(policy.planner) }), asked: new Map(),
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

  /** Whether a lookup id is of the form `<planner>:<snapshot>:<hash>` and names a planner this actor is granted. */
  mayCite(actor: string, lookup: string): boolean {
    const match = /^(.+):[1-9][0-9]*:[0-9a-f]{16}$/u.exec(lookup);
    return !!match && this.planners.has(match[1]!) && !!this.actors.get(actor)?.senses.has(`${INSTRUMENT_SENSE_PREFIX}${match[1]}`);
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
  go(ctx: GoalStepContext, seq: number, actorId: string, input: GoInput, causes: readonly string[], extra?: Record<string, unknown>,
    cited?: PlannerLookup): GoAttempt {
    const from = ctx.spatial.presence[actorId];
    if (from === undefined) return this.goOnFoot(ctx, seq, actorId, input, causes, extra);
    if (from === input.to && !input.through) return { code: "already_there" };
    const options = this.travelOptions([actorId], from, input.to, input.through);
    const picked = input.route !== undefined ? options.find((entry) => entry.option.key === input.route)
      : input.mode !== undefined ? options.find((entry) => entry.option.mode === input.mode) : options[0];
    if (!picked) return { code: input.mode !== undefined && input.route === undefined && options.length > 0 ? "unknown_mode" : "no_way" };
    // A cited lookup is ledgered first, and the departure names it as a cause. An agent's must be its
    // own and describe this go: its first leg goes where the go goes, by the way the go names.
    const lookup = input.lookup === undefined ? undefined : cited ?? this.lookupOf(actorId, input.lookup, input.query);
    if (lookup === "lookup_mismatch") return { code: "lookup_mismatch" };
    const first = typeof lookup === "object" ? lookup.answer.legs[0] : undefined;
    if (!cited && first && (first.to !== input.to || (input.route !== undefined && first.way !== input.route))) return { code: "lookup_mismatch" };
    const answered = typeof lookup === "object" ? this.answeredEvent(ctx, seq, actorId, from, lookup) : undefined;
    const events: RuntimeTraceEvent[] = answered ? [answered] : [];
    const result = departParty(ctx.runId, answered ? seq + 1 : seq, ctx.tick, ctx.simTime,
      { riders: [actorId], to: input.to, named: input.route !== undefined, travel: picked.travel,
        extra: { ...extra, ...(answered && { lookup: input.lookup }) } },
      answered ? [...causes, answered.event_id] : causes, ctx.spatial, (event) => events.push(event));
    if (!result.departed) return { code: "no_way" };
    const actor = this.actors.get(actorId);
    if (actor) actor.trip = { from, to: input.to, key: habitWay(picked.option.key, input.through), departed: ctx.tick, prior: picked.option.ticks };
    return { seq: result.seq, events, ...(typeof lookup === "string" && { warning: lookup }) };
  }

  /**
   * A go from an actor already travelling: on foot (walking, or at or on its way to a stop) it
   * walks on from where it stands; otherwise it is refused. Only a walk can start mid-way.
   */
  private goOnFoot(ctx: GoalStepContext, seq: number, actorId: string, input: GoInput, causes: readonly string[], extra?: Record<string, unknown>): GoAttempt {
    if (!ctx.spatial.transit.has(actorId)) return { code: "no_way" };
    // Changing course on the way is opted into by the act itself, so a world that never does keeps its course.
    if (input.replan !== true || (input.route ?? DERIVED_WALK) !== DERIVED_WALK || (input.mode ?? "walk") !== "walk") return { code: "already_travelling" };
    const event = rerouteOnFoot(ctx.spatial.clearance, this.derived, ctx.spatial.transit,
      { runId: ctx.runId, seq, tick: ctx.tick, simTime: ctx.simTime, actor: actorId, to: input.to, through: input.through, causes, extra });
    if (!event) return { code: "already_travelling" };
    // A trip changed on the way teaches no habit.
    delete this.actors.get(actorId)?.trip;
    return { seq: seq + 1, events: [event] };
  }

  /** The lookup an agent's go cites, from the planner it names, if the agent is granted that planner. */
  private lookupOf(actorId: string, lookup: string, query: unknown): PlannerLookup | LookupWarning | "lookup_mismatch" {
    const instrument = lookup.replace(/:[^:]*:[^:]*$/u, "");
    const planner = this.planners.get(instrument);
    if (!planner || !this.actors.get(actorId)?.senses.has(`${INSTRUMENT_SENSE_PREFIX}${instrument}`)) return "lookup_mismatch";
    return planner.cite(actorId, lookup, query);
  }

  private answeredEvent(ctx: GoalStepContext, seq: number, actor: string, from: string, lookup: PlannerLookup): RuntimeTraceEvent {
    return createCanonicalEventEnvelope({
      runId: ctx.runId, seq, kind: "instrument.answered", simTime: ctx.simTime, provenance: "mechanical",
      actor, target: lookup.answer.instrument, scope: from,
      payload: { instrument: lookup.answer.instrument, lookup: lookup.answer.lookup, snapshot: lookup.answer.snapshot, tick: ctx.tick,
        query: lookup.query, answer: lookup.answer },
      streamId: DEFAULT_EMITTER_STREAM_ID, principalId: DEFAULT_PRINCIPAL_ID, causeEventIds: [lookup.snapshotEventId]
    }) as RuntimeTraceEvent;
  }

  /** Mechanical acts decided at the end of the last tick, in actor id order. A refused act is told back at the next decision. */
  applyDecided(ctx: GoalStepContext, seq: number): number {
    for (const actor of this.actors.values()) {
      for (const act of actor.pending.splice(0)) {
        const cited = act.input.lookup === undefined ? undefined : actor.asked.get(act.input.lookup);
        const attempt = this.go(ctx, seq, actor.id, act.input, [ctx.clockSyncId], { policy: actor.policyId }, cited);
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
      const map: PublicMap = { secondsPerTick: this.secondsPerTick, options: (from, to, through) => this.travelOptions([actor.id], from, to, through).map((entry) => entry.option) };
      const draw = (key: string) => drawUnitForKey(`${this.seed.trim()}:goal:${actor.id}:${key}`);
      const refused = actor.refused.splice(0);
      actor.asked.clear();
      const planner = actor.planner;
      const access: PlannerAccess | undefined = planner && {
        modes: this.modes,
        ask: (input) => {
          const lookup = planner.ask(actor.id, presence[actor.id], tick, input)?.lookup;
          if (lookup) actor.asked.set(lookup.answer.lookup, lookup);
          return lookup?.answer ?? null;
        }
      };
      const decision = decideGoalSeeker(actor.policy!, map, { now, senses, notices, due, refused, affordances: actor.affordances }, actor.store, draw, access);
      actor.decided = true;
      actor.pending = decision.acts;
      actor.due = decision.next;
    }
  }

  /**
   * One sense of one actor, refused unless it is granted. An agent's agenda carries its notices
   * after `since`; a planner sense given a query `input` carries its answer, unrecorded.
   */
  observe(actorId: string, sense: string, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>,
    tick: number, since?: number, input?: unknown): ObserveResult {
    const actor = this.actors.get(actorId);
    if (!actor) return { ok: false, code: "unknown_actor" };
    const planner = sense.startsWith(INSTRUMENT_SENSE_PREFIX) ? this.planners.get(sense.slice(INSTRUMENT_SENSE_PREFIX.length)) : undefined;
    if (!planner && !(ACTOR_SENSES as readonly string[]).includes(sense)) return { ok: false, code: "unknown_sense" };
    if (!actor.senses.has(sense)) return { ok: false, code: "not_granted" };
    if (input !== undefined) {
      const asked = planner?.ask(actorId, presence[actorId], tick, input);
      if (!asked) return { ok: false, code: "invalid_input" };
      return { ok: true, observation: { ...planner!.view()!, answer: asked.lookup?.answer ?? null, ...(asked.lookup && { query: asked.lookup.query }) } };
    }
    const observation = this.read(actor, sense as ActorSense, presence, transit);
    if (sense === "sense:agenda" && actor.agent) return { ok: true, observation: { ...observation as object, ...actor.log.read(since) } as NonNullable<ActorObservations[ActorSense]> };
    return { ok: true, observation: observation ?? null };
  }

  private readAll(actor: EngineActor, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>): ActorObservations {
    const senses: ActorObservations = {};
    for (const sense of [...actor.senses].sort() as ActorSense[]) {
      const observation = this.read(actor, sense, presence, transit);
      if (observation) Object.assign(senses, { [sense]: observation });
    }
    return senses;
  }

  private read(actor: EngineActor, sense: ActorSense, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>) {
    if (sense === "sense:agenda") return actor.agenda.observe();
    if (sense === "sense:here") return observeHere(actor.id, presence, transit);
    return this.planners.get(sense.slice(INSTRUMENT_SENSE_PREFIX.length))?.view();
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
