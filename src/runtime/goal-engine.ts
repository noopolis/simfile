import { drawUnitForKey } from "../kernel/stochastic.js";
import { ACTOR_SENSES, INSTRUMENT_SENSE_PREFIX, throughPlace, type ActorSense } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import { buildAnsweredEvent, byOrdinal, emitGoalOutcome, memberActor, namedActors, WakeQueue, type EngineActor } from "./goal-actors.js";
import { decideGoalSeeker, habitKey, habitWay, learnHabit, type PlannerAccess, type PublicMap } from "./goal-seeker.js";
import { deriveNotices, observeHere, travelNoticesUnchanged } from "./goal-senses.js";
import { dayOf } from "./goal-time.js";
import type { CohortMembers } from "./cohort-members.js";
import { ledgerSlot, type LedgerSlot, type TripStreams } from "./trip-streams.js";
import { DERIVED_WALK, freezeClone, type ActorObservations, type GoAct, type GoInput, type GoRefusal, type Situation } from "./goal-types.js";
import { perPersonMembers } from "./group-flow-trips.js";
import { departParty, type SpatialActionContext } from "./rule-actions.js";
import type { DerivedWalking } from "./derived-walk.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { ProfileRestTracker } from "./profile-rest.js";
import type { ResolvedMovementProfile } from "../schema/profiles.js";
import { rerouteOnFoot } from "./replan.js";
import type { PlannerAnswer, PlannerLookup, RoutePlanner } from "./route-planner.js";
import type { TravelOptions } from "./trace-compile.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";

export interface GoalStepContext {
  runId: string; tick: number; simTime: number; clockSyncId: string; spatial: SpatialActionContext; emit: (event: RuntimeTraceEvent) => void;
}
export type LookupWarning = "lookup_expired";
export type GoAttempt = { seq: number; events: RuntimeTraceEvent[]; code?: undefined; warning?: LookupWarning } | { code: GoRefusal };
export type ObserveResult =
  | { ok: true; observation: NonNullable<ActorObservations[ActorSense]> | null }
  | { ok: false; code: "unknown_actor" | "unknown_sense" | "not_granted" | "invalid_input" };

/** Goals, notices and policies for every actor with goals (named actors and cohort members). */
export class GoalEngine {
  private readonly actors = new Map<string, EngineActor>();
  private readonly named: EngineActor[];
  private readonly queue = new WakeQueue();
  /** Members travelling: read every tick, as holds can change. */
  private readonly moving = new Set<EngineActor>();
  /** Members to read at the end of this tick. */
  private readonly touched = new Set<EngineActor>();
  private readonly waiting = new Set<EngineActor>();
  /** Members at rest, by place. */
  private readonly resting = new Map<string, Set<string>>();
  /** Active moving members whose policy has `replan: true` (checked during coarse spans). */
  private readonly movingReplan = new Set<EngineActor>();
  /** Active moving actors whose current transit carries `through` waypoints. */
  private readonly throughActors = new Set<string>();
  /** Members wired to each planner, and the last snapshot they were woken for. */
  private readonly wired = new Map<string, { actors: EngineActor[]; seen?: number }>();
  private readonly modes: readonly string[];
  private readonly crowd: EngineActor[] = [];
  private tick = 0;
  /** Diagnostics: wake every member every tick, as if there were no queue. The run must not change. */
  wakeEveryMember = false;

  constructor(simfile: Simfile, private readonly travelOptions: TravelOptions, private readonly seed: string,
    private readonly secondsPerTick: number, private readonly planners: ReadonlyMap<string, RoutePlanner> = new Map(),
    private readonly derived?: DerivedWalking, private readonly members?: CohortMembers, private readonly streams?: TripStreams,
    private readonly groups?: LinkedGroups, private readonly restTracker?: ProfileRestTracker,
    private readonly profileOf?: (actor: string) => ResolvedMovementProfile,
    private readonly speedOf?: (actor: string) => number | undefined) {
    this.modes = [...new Set(["walk", ...Object.keys(simfile.movement_profiles ?? {}),
      ...Object.values(simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])])].sort();
    this.named = namedActors(simfile, planners);
    for (const actor of this.named) this.actors.set(actor.id, actor);
    let ordinal = Object.keys(simfile.actors ?? {}).length;
    const memberIds = members ? perPersonMembers(simfile, members) : [];
    for (const id of memberIds) {
      const actor = memberActor(simfile, members!, planners, id, ordinal++);
      this.actors.set(id, actor);
      this.crowd.push(actor);
      let restSet = this.resting.get(actor.resting!);
      if (!restSet) { restSet = new Set(); this.resting.set(actor.resting!, restSet); }
      restSet.add(actor.id);
      this.queue.schedule(actor, 0);
      if (actor.planner) {
        const entry = this.wired.get(actor.planner.id) ?? { actors: [] };
        entry.actors.push(actor);
        this.wired.set(actor.planner.id, entry);
      }
    }
  }

  get size(): number { return this.actors.size; }
  mayGo(actor: string, affordance = "affordance:go"): boolean { const entry = this.actors.get(actor); return !!entry?.agent && entry.affordances.includes(affordance); }
  mayCite(actor: string, lookup: string): boolean {
    const match = /^(.+):[1-9][0-9]*:[0-9a-f]{16}$/u.exec(lookup);
    return !!match && this.planners.has(match[1]!) && !!this.actors.get(actor)?.senses.has(`${INSTRUMENT_SENSE_PREFIX}${match[1]}`);
  }
  crowdCounts(): { at: Record<string, number>; travelling: number } {
    return { at: Object.fromEntries([...this.resting].filter(([, set]) => set.size > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([place, set]) => [place, set.size])), travelling: this.moving.size };
  }
  restingAt(place: string): ReadonlySet<string> | undefined { return this.resting.get(place); }
  private placeOf(actor: EngineActor, presence: Readonly<Record<string, string>>): string | undefined { return actor.resting ?? presence[actor.id]; }
  private placeOfId(id: string, presence: Readonly<Record<string, string>>): string | undefined {
    const entry = this.actors.get(id);
    return entry ? this.placeOf(entry, presence) : presence[id];
  }

  private rest(actor: EngineActor, place: string | undefined): void {
    if (actor.resting !== undefined) this.resting.get(actor.resting)?.delete(actor.id);
    if (place === undefined) delete actor.resting;
    else {
      actor.resting = place;
      let set = this.resting.get(place);
      if (!set) { set = new Set(); this.resting.set(place, set); }
      set.add(actor.id);
    }
  }

  /** Wakes a member again at its agenda's next change or its requested decision time. */
  private reschedule(actor: EngineActor): void {
    const next = Math.ceil(actor.agenda.nextChange() / this.secondsPerTick - 1e-9);
    this.queue.schedule(actor, Math.max(this.tick + 1, next));
    if (actor.due !== undefined && actor.due > this.tick) this.queue.schedule(actor, actor.due);
  }

  /** Arrivals close the goals they reach; then goals open and give up on the clock. */
  settle(ctx: GoalStepContext, seq: number, arrivals: readonly { actor: string; place: string; eventId: string; through?: readonly string[] }[]): number {
    this.tick = ctx.tick;
    const woken = new Set(this.queue.take(ctx.tick));
    if (this.wakeEveryMember) for (const actor of this.crowd) woken.add(actor);
    for (const actorId of this.throughActors) {
      const state = ctx.spatial.transit.get(actorId);
      if (!state?.through) { this.throughActors.delete(actorId); continue; }
      const actor = this.actors.get(actorId);
      if (!actor) continue;
      const passed = state.through.filter((mark) => (state.progress ?? 0) >= mark.progress - 1e-9).length;
      for (let i = actor.passed; i < passed; i += 1) actor.agenda.visit(state.through[i]!.place);
      actor.passed = passed;
    }
    const arrivedThrough = new Map<string, readonly string[]>();
    for (const arrival of arrivals) {
      const actor = this.actors.get(arrival.actor);
      if (!actor) continue;
      if (actor.trip?.to === arrival.place && actor.policy)
        learnHabit(actor.store, habitKey(actor.trip.from, actor.trip.to, actor.trip.key), actor.trip.prior, ctx.tick - actor.trip.departed, actor.policy.learn);
      delete actor.trip;
      if (actor.member) {
        // A member goes indoors: it leaves the presence it held for the arrival.
        delete ctx.spatial.presence[actor.id];
        this.rest(actor, arrival.place);
        this.moving.delete(actor);
        this.movingReplan.delete(actor);
        woken.add(actor);
      }
      this.throughActors.delete(actor.id);
      if (arrival.through) {
        for (let i = actor.passed; i < arrival.through.length; i += 1) actor.agenda.visit(arrival.through[i]!);
        arrivedThrough.set(actor.id, arrival.through);
      }
      actor.passed = 0;
      const outcome = actor.agenda.arrive(arrival.place, ctx.simTime, arrival.through);
      if (outcome) seq = emitGoalOutcome(this.streams, ctx.runId, ctx.tick, ctx.simTime, seq, actor.id, outcome, [arrival.eventId], ctx.emit);
      this.groups?.onArrival(arrival.actor, arrival.place, (id) => this.placeOfId(id, ctx.spatial.presence), ctx.tick, arrival.eventId);
    }
    for (const actor of [...this.named, ...[...woken].sort(byOrdinal)]) {
      for (const outcome of actor.agenda.advance(ctx.simTime, this.placeOf(actor, ctx.spatial.presence), arrivedThrough.get(actor.id)))
        seq = emitGoalOutcome(this.streams, ctx.runId, ctx.tick, ctx.simTime, seq, actor.id, outcome, [ctx.clockSyncId], ctx.emit);
      if (!actor.member) continue;
      this.touched.add(actor);
      this.reschedule(actor);
    }
    return seq;
  }

  go(ctx: GoalStepContext, seq: number, actorId: string, input: GoInput, causes: readonly string[], extra?: Record<string, unknown>,
    cited?: PlannerLookup): GoAttempt {
    const placeOf = (id: string) => this.placeOfId(id, ctx.spatial.presence);
    const from = placeOf(actorId);
    if (from === undefined) return this.goOnFoot(ctx, seq, actorId, input, causes, extra);
    if (from === input.to && !input.through) {
      if (input.group === "rejoin") this.groups?.departureParty(actorId, from, placeOf, ctx.spatial.transit, "rejoin", ctx.tick, causes);
      return { code: "already_there" };
    }
    const party = this.groups
      ? this.groups.departureParty(actorId, from, placeOf, ctx.spatial.transit, input.group, ctx.tick, causes)
      : { riders: [actorId] as string[] };
    const options = this.travelOptions(party.riders, from, input.to, input.through);
    const picked = input.route !== undefined
      ? options.find((entry) => entry.option.key === input.route && (input.mode === undefined || entry.option.mode === input.mode) && !entry.option.transferTo)
        ?? options.find((entry) => entry.option.key === input.route && (input.mode === undefined || entry.option.mode === input.mode))
      : input.mode !== undefined ? options.find((entry) => entry.option.mode === input.mode && !entry.option.transferTo)
        ?? options.find((entry) => entry.option.mode === input.mode)
      : options.find((entry) => !entry.option.transferTo) ?? options[0];
    if (!picked) return { code: input.mode !== undefined && input.route === undefined && options.length > 0 ? "unknown_mode" : "no_way" };
    if (picked.travel.excluded?.length) {
      if (!party.groupId) return { code: "no_way" };
      this.groups!.splitMembers(party.groupId, picked.travel.excluded, "no_route", ctx.tick, from, causes);
      const dropped = new Set(picked.travel.excluded);
      party.riders = party.riders.filter((id) => !dropped.has(id));
    }
    const targetTo = picked.travel.transferTo ?? input.to;
    const lookup = input.lookup === undefined ? undefined : cited ?? this.lookupOf(actorId, input.lookup, input.query);
    if (lookup === "lookup_mismatch") return { code: "lookup_mismatch" };
    const first = typeof lookup === "object" ? lookup.answer.legs[0] : undefined;
    if (!cited && first && (first.to !== targetTo || (input.route !== undefined && first.way !== input.route))) return { code: "lookup_mismatch" };
    if (picked.travel.switchFrom && picked.travel.profile && this.restTracker) {
      if (party.riders.some((id) => !this.restTracker!.canSwitchAt(id, from, picked.travel.switchFrom, picked.travel.profile))) return { code: "no_way" };
      for (const id of party.riders) this.restTracker.switchAt(id, from, picked.travel.switchFrom, picked.travel.profile, ctx.tick, causes);
    }
    const restingMembers: EngineActor[] = [], undoTrips: (() => void)[] = [];
    for (const id of party.riders) {
      const entry = this.actors.get(id);
      if (!entry?.member) continue;
      if (entry.resting !== undefined) { ctx.spatial.presence[id] = from; restingMembers.push(entry); }
      const undo = this.streams?.startTrip(id, { ends: [from, targetTo], passed: (input.through ?? []).map(throughPlace),
        goals: this.members!.goalPlaces(entry.member), rides: !!picked.travel.ride, walks: !!(picked.travel.walk || picked.travel.ride), drives: !!picked.travel.switchFrom && !picked.travel.ride && picked.travel.profile !== undefined && picked.travel.profile !== "walk" });
      if (undo) undoTrips.push(undo);
    }
    const answered = typeof lookup === "object" ? buildAnsweredEvent(this.streams, ctx.runId, ctx.tick, ctx.simTime, seq, actorId, from, lookup) : undefined;
    const events: RuntimeTraceEvent[] = answered ? [answered.event] : [];
    const result = departParty(ctx.runId, answered ? answered.slot.next : seq, ctx.tick, ctx.simTime,
      { riders: party.riders, to: targetTo, named: input.route !== undefined, travel: picked.travel, with: input.with,
        ...(party.groupId && { group: party.groupId }), extra: { ...extra, ...(answered && { lookup: input.lookup }) } },
      answered ? [...causes, answered.event.event_id] : causes, ctx.spatial, (event) => events.push(event));
    if (!result.departed) {
      undoTrips.forEach((undo) => undo());
      for (const entry of restingMembers) delete ctx.spatial.presence[entry.id];
      return { code: "no_way" };
    }
    if (input.group === "rejoin") this.groups?.markManualRejoin(actorId, input.to);
    for (const entry of restingMembers) {
      this.rest(entry, undefined);
      this.moving.add(entry);
      if (entry.policy?.replan) this.movingReplan.add(entry);
      this.touched.add(entry);
    }
    for (const id of party.riders) {
      const entry = this.actors.get(id);
      if (entry) { entry.passed = 0; entry.trip = { from, to: input.to, key: habitWay(picked.option.key, input.through), departed: ctx.tick, prior: picked.option.ticks }; }
      if (ctx.spatial.transit.get(id)?.through) this.throughActors.add(id);
    }
    return { seq: result.seq, events, ...(typeof lookup === "string" && { warning: lookup }) };
  }

  /** A go from an actor already travelling on foot. */
  private goOnFoot(ctx: GoalStepContext, seq: number, actorId: string, input: GoInput, causes: readonly string[], extra?: Record<string, unknown>): GoAttempt {
    if (!ctx.spatial.transit.has(actorId)) return { code: "no_way" };
    const profileId = ctx.spatial.clearance?.hasProfiles ? ctx.spatial.clearance.profileOf?.(actorId)?.id : undefined;
    if (input.replan !== true || (input.route ?? DERIVED_WALK) !== DERIVED_WALK || (input.mode !== undefined && input.mode !== "walk" && input.mode !== profileId)) return { code: "already_travelling" };
    let slot: LedgerSlot | undefined;
    const event = rerouteOnFoot(ctx.spatial.clearance, this.derived, ctx.spatial.transit,
      { runId: ctx.runId, tick: ctx.tick, simTime: ctx.simTime, actor: actorId, to: input.to, through: input.through, with: input.with, causes, extra,
        slot: () => slot = ledgerSlot(this.streams, actorId, "presence.rerouted", seq) });
    if (!event) return { code: "already_travelling" };
    // A trip changed on the way teaches no habit.
    const actor = this.actors.get(actorId);
    if (actor) {
      delete actor.trip;
      actor.passed = 0;
    }
    if (ctx.spatial.transit.get(actorId)?.through) this.throughActors.add(actorId);
    else this.throughActors.delete(actorId);
    return { seq: slot!.next, events: [event] };
  }

  /** The lookup an agent's go cites, from the planner it names, if the agent is granted that planner. */
  private lookupOf(actorId: string, lookup: string, query: unknown): PlannerLookup | LookupWarning | "lookup_mismatch" {
    const instrument = lookup.replace(/:[^:]*:[^:]*$/u, "");
    const planner = this.planners.get(instrument);
    if (!planner || !this.actors.get(actorId)?.senses.has(`${INSTRUMENT_SENSE_PREFIX}${instrument}`)) return "lookup_mismatch";
    return planner.cite(actorId, lookup, query);
  }

  /** Mechanical acts decided at the end of the last tick, in actor id order. A refused act is told back at the next decision. */
  applyDecided(ctx: GoalStepContext, seq: number): number {
    const members = [...this.waiting].sort(byOrdinal);
    this.waiting.clear();
    for (const actor of [...this.named, ...members]) {
      if (actor.pending.length === 0) continue;
      for (const act of actor.pending.splice(0)) {
        const cited = act.input.lookup === undefined ? undefined : actor.asked.get(act.input.lookup);
        const attempt = this.go(ctx, seq, actor.id, act.input, [ctx.clockSyncId], { policy: actor.policyId }, cited);
        if (attempt.code) {
          actor.refused.push({ input: act.input, code: attempt.code });
          actor.due = ctx.tick;
          if (actor.member) this.touched.add(actor);
          continue;
        }
        attempt.events.forEach(ctx.emit);
        seq = attempt.seq;
      }
    }
    return seq;
  }

  /** Reads every awake actor's granted senses at the end of a tick, queues notices, and asks mechanical policies. */
  decide(tick: number, simTime: number, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>, coarse = false): void {
    const now = { tick, sim_time: simTime, day: dayOf(simTime) };
    for (const [id, entry] of this.wired) {
      const planner = this.planners.get(id);
      const meta = planner?.currentMeta();
      if (!meta || meta.seq === entry.seen) continue;
      entry.seen = meta.seq;
      // With no error noise and identical closures, every deterministic query yields the same times.
      if (!meta.closuresChanged && !planner!.hasError) continue;
      for (const actor of entry.actors) this.touched.add(actor);
    }
    if (coarse) {
      for (const actor of this.movingReplan) {
        const st = transit.get(actor.id);
        if (st && (st.navigation === "blocked" || st.navigation === "full" || st.full)) this.touched.add(actor);
      }
    } else {
      for (const actor of this.moving) {
        const state = transit.get(actor.id);
        if (state && actor.decided && (actor.due === undefined || actor.due > tick)
          && travelNoticesUnchanged(state, actor.sortedSenses, actor.last, actor.agenda, this.planners)) continue;
        this.touched.add(actor);
      }
    }
    const awake = [...this.touched].sort(byOrdinal);
    this.touched.clear();
    for (const actor of [...this.named, ...awake]) {
      const senses = this.readAll(actor, presence, transit);
      const notices = deriveNotices(actor.last, senses);
      actor.last = senses;
      if (actor.agent) {
        actor.log!.push(notices);
        continue;
      }
      if (this.groups?.defersToLeader(actor.id, (id) => this.placeOfId(id, presence))) continue;
      const due = actor.due !== undefined && actor.due <= tick;
      if (actor.decided && !due && notices.length === 0) continue;
      const map: PublicMap = {
        secondsPerTick: this.secondsPerTick,
        options: (from, to, through) => this.travelOptions([actor.id], from, to, through).map((entry) => entry.option),
        ...(this.restTracker && this.profileOf && {
          alternateRest: (from, fullPlace, goalPlace) =>
            this.restTracker!.findAlternateRest(actor.id, this.profileOf!(actor.id), this.speedOf?.(actor.id), from, fullPlace, goalPlace, this.derived)
        })
      };
      const draw = (key: string) => drawUnitForKey(`${this.seed.trim()}:goal:${actor.drawKey}:${key}`);
      const refused = actor.refused.splice(0);
      actor.asked.clear();
      const planner = actor.planner;
      const deferred = planner ? new Map<PlannerAnswer, () => PlannerLookup>() : undefined;
      const access: PlannerAccess | undefined = planner && {
        modes: this.modes,
        ask: (input) => {
          const plan = planner.planForPolicy(actor.id, this.placeOf(actor, presence), tick, input);
          if (!plan) return null;
          deferred!.set(plan.answer, plan.materialize);
          return plan.answer;
        },
        commit: (answer) => {
          const lookup = deferred!.get(answer)!();
          actor.asked.set(lookup.answer.lookup, lookup);
          return lookup.answer;
        }
      };
      const decision = decideGoalSeeker(actor.policy!, map, { now, senses, notices, due, refused, affordances: actor.affordances }, actor.store, draw, access);
      if (decision.acts.length === 0) actor.asked.clear();
      actor.decided = true;
      actor.pending = decision.acts;
      actor.due = decision.next;
      if (!actor.member) continue;
      if (decision.acts.length > 0) this.waiting.add(actor);
      if (decision.next !== undefined) this.queue.schedule(actor, Math.max(tick + 1, decision.next));
    }
  }

  /**
   * One sense of one actor, refused unless it is granted. An agent's agenda carries its notices
   * after `since`; a planner sense given a query `input` carries its answer, unrecorded.
   */
  observe(actorId: string, sense: string, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>,
    tick: number, since?: number, input?: unknown): ObserveResult {
    const actor = this.actors.get(actorId);
    if (!actor) return Object.freeze({ ok: false, code: "unknown_actor" });
    const planner = sense.startsWith(INSTRUMENT_SENSE_PREFIX) ? this.planners.get(sense.slice(INSTRUMENT_SENSE_PREFIX.length)) : undefined;
    if (!planner && !(ACTOR_SENSES as readonly string[]).includes(sense)) return Object.freeze({ ok: false, code: "unknown_sense" });
    if (!actor.senses.has(sense)) return Object.freeze({ ok: false, code: "not_granted" });
    if (input !== undefined) {
      const asked = planner?.ask(actorId, this.placeOf(actor, presence), tick, input);
      if (!asked) return Object.freeze({ ok: false, code: "invalid_input" });
      return Object.freeze({ ok: true, observation: freezeClone({ ...planner!.view()!, answer: asked.lookup?.answer ?? null, ...(asked.lookup && { query: asked.lookup.query }) }) });
    }
    const observation = this.read(actor, sense as ActorSense, presence, transit);
    if (sense === "sense:agenda" && actor.agent)
      return Object.freeze({ ok: true, observation: freezeClone({ ...observation as object, ...actor.log!.read(since) }) as NonNullable<ActorObservations[ActorSense]> });
    return Object.freeze({ ok: true, observation: observation === undefined ? null : freezeClone(observation) });
  }

  private readAll(actor: EngineActor, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>): ActorObservations {
    const senses: ActorObservations = {};
    for (const sense of actor.sortedSenses) {
      const observation = this.read(actor, sense, presence, transit);
      if (observation) (senses as Record<string, unknown>)[sense] = observation;
    }
    return senses;
  }

  private read(actor: EngineActor, sense: ActorSense, presence: Readonly<Record<string, string>>, transit: ReadonlyMap<string, TransitState>) {
    if (sense === "sense:agenda") return actor.agenda.observe();
    if (sense === "sense:here") return actor.resting !== undefined ? { place: actor.resting } : observeHere(actor.id, presence, transit);
    return this.planners.get(sense.slice(INSTRUMENT_SENSE_PREFIX.length))?.currentView();
  }
}
