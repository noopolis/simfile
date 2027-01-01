// Travelling groups. A group decides with the same goal rule a person uses (its leader's agenda,
// time over mode preference, its planner when it has one), walks the links as a count, waits at
// the stop, boards real bodies up to their capacity (the rest wait for the next one), rides and
// alights. Nothing here reads a camera, so the same groups board whether watched or not.

import { drawUnitForKey } from "../kernel/stochastic.js";
import { memberId } from "../schema/cohorts.js";
import { holderAccessProfile } from "../schema/access.js";
import { ActorAgenda } from "./goal-agenda.js";
import { compileGoalSeeker, decideGoalSeeker, type PlannerAccess, type PublicMap } from "./goal-seeker.js";
import { dayOf } from "./goal-time.js";
import { DERIVED_WALK, type GoInput, type TravelOption } from "./goal-types.js";
import type { CrowdRun, Hop, Journey, JourneyWorld, Roster, ServiceCrowd } from "./group-flow-journey-types.js";
import type { FlowLeg } from "./group-flow-rides.js";
import { JourneyCounts } from "./group-flow-counts.js";
import { FlowObserverV1 } from "./group-flow-detail.js";
import { WalkingDemand } from "./group-flow-demand.js";
import { TripTally } from "./group-flow-trip-tally.js";
import type { FlowGroupSpec } from "./group-flow-trips.js";

export type { CrowdRun, JourneyWorld, ServiceCrowd };

const GO = ["affordance:go"] as const;
/** A group that has waited this long for a body gives the ride up and decides again. */
const WAIT_GIVE_UP_SECONDS = 1800;

export class FlowJourneys implements ServiceCrowd {
  private readonly journeys: Journey[] = [];
  private readonly waiting = new Map<string, Journey[]>();
  private readonly riding = new Map<string, Journey[]>();
  private readonly lines = new Map<string, { index: Map<string, number>; travel: number[] }>();
  private readonly modes: string[];
  private readonly cohorts = new Map<string, Roster>();
  /** Journeys whose hop or decision falls on this tick. Stale entries are skipped. */
  private readonly wakeAt = new Map<number, Journey[]>();
  private readonly armed = new Array<number | undefined>();
  private readonly census = new JourneyCounts();
  /** Last tick `beforeWalk` started. A wake at or before it, raised outside that pass, moves to the next tick. */
  private processed = -1;
  private passing = false;
  private readonly demand?: WalkingDemand;
  private readonly tally: TripTally;
  private readonly parkedAt: Record<string, Record<string, number>> = {};
  /** Whether service bodies board these riders. Without them a ride takes its declared ticks. */
  boarding = false;
  /** Optional ledger hook when crowd members board or alight a service body. */
  onTransit?: (kind: "service.boarded" | "service.alighted", agent: string, line: string, body: string, stop: string) => void;

  constructor(private readonly world: JourneyWorld, specs: Iterable<FlowGroupSpec>) {
    const { simfile, members } = world;
    this.tally = new TripTally(new Set([...Object.values(simfile.services ?? {}).flatMap((line) => line.stops.map((stop) => stop.id)),
      ...Object.values(simfile.routes).flatMap((route) => route.ride ? [route.from, route.to] : [])]));
    for (const [id, line] of Object.entries(simfile.services ?? {}))
      this.lines.set(id, { index: new Map(line.stops.map((stop, i) => [stop.id, i])), travel: line.stops.map((stop) => stop.travel_ticks) });
    this.modes = [...new Set(["walk", ...Object.keys(simfile.movement_profiles ?? {}),
      ...Object.values(simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])])].sort();
    // A compiled policy is immutable. Keep this table local to the world build:
    // learning and failed routes still belong to individual journeys.
    const policies = new Map<string, Map<number | undefined, Journey["policy"]>>();
    for (const spec of specs) {
      const setup = members.parameters(spec.leader)!;
      const policyId = members.cohort(setup.cohort)!.policy;
      const policy = simfile.policies![policyId]!;
      if (policy.kind !== "goal_seeker") continue;
      let roster = this.cohorts.get(setup.cohort);
      if (!roster) {
        roster = { cohort: setup.cohort, own: new Array<Journey>(members.cohort(setup.cohort)!.count), away: new Map() };
        this.cohorts.set(setup.cohort, roster);
      }
      let margins = policies.get(policyId);
      if (!margins) policies.set(policyId, margins = new Map());
      let compiled = margins.get(setup.margin);
      if (!compiled || setup.learn !== undefined) {
        compiled = compileGoalSeeker(policy, setup);
        if (setup.learn === undefined) margins.set(setup.margin, compiled);
      }
      const agenda = spec.goals ? new ActorAgenda(spec.goals)
        : new ActorAgenda(members.goals(setup.cohort), members.resolveGoal, members.agendaLead(setup), setup);
      const journey: Journey = {
        id: spec.id, leader: spec.leader, roster, members: spec.members, agenda, store: {}, place: spec.start,
        policy: compiled,
        ...(policy.planner !== undefined && { planner: world.planners.get(policy.planner) }),
        due: 0, refused: undefined, splits: 0, outing: spec.goals !== undefined, ...(spec.goals !== undefined && { home: spec.start }),
        index: this.journeys.length
      };
      const own = holderAccessProfile(simfile, members.cohort(setup.cohort)!);
      if (own !== undefined && world.rideFlows?.has(own)) journey.ride = own;
      this.journeys.push(journey);
      if (!journey.outing) for (const member of spec.members) roster.own[member] = journey;
    }
    if (simfile.navigation?.flow_demand) this.demand = new WalkingDemand(world, simfile.navigation.flow_demand, this.journeys);
    for (const journey of this.journeys) this.follow(journey);
  }
  private observer?: FlowObserverV1;
  observeFlows(): FlowObserverV1 {
    return this.observer ??= new FlowObserverV1(this.world, this.journeys);
  }

  get size(): number { return this.journeys.length; }

  /** Whether a cohort travels in groups here: its rides are counts, with no trip of its own to withhold. */
  carriesCohort(cohort: string): boolean { return this.cohorts.has(cohort); }

  /** Ends timed legs, gives up long waits and decides for groups standing at a place, before walks step. */
  beforeWalk(tick: number): void {
    this.processed = tick;
    this.passing = true;
    this.demand?.begin(tick);
    const giveUp = Math.ceil(WAIT_GIVE_UP_SECONDS / this.world.secondsPerTick);
    for (let guard = 0; guard < 4; guard += 1) {
      const due = this.wakeAt.get(tick);
      if (!due) break;
      this.wakeAt.delete(tick);
      this.wakeDue(due, tick, tick, giveUp);
    }
    this.demand?.release((j, to, route, speed) => {
      j.place = undefined;
      j.hop = { kind: "walk", to };
      this.tally.leg(j, "walk");
      this.world.flows.launch(j.id, j.members.length, route, speed, this.world.spacing, j.index);
      this.follow(j);
    });
    this.passing = false;
  }
  private wakeDue(due: readonly Journey[], scheduled: number, tick: number, giveUp: number): void {
    for (let n = 0; n < due.length; n += 1) {
      const journey = due[n]!;
      if (this.armed[journey.index] !== scheduled) continue;
      const hop = journey.hop;
      if (hop && (hop.kind === "timed" || hop.kind === "exit") && tick >= hop.until) this.arrive(journey, hop.to, tick, hop.kind === "timed" ? hop.through : undefined, tick);
      else if (hop?.kind === "access" && tick >= hop.until) {
        journey.hop = { ...hop, kind: "wait", until: tick + giveUp };
        const key = `${hop.ride.line}\u0000${hop.ride.board}`;
        const queue = this.waiting.get(key);
        if (queue) queue.push(journey);
        else this.waiting.set(key, [journey]);
        this.follow(journey);
      } else if (hop?.kind === "wait" && tick >= hop.until) {
        const key = `${hop.ride.line}\u0000${hop.ride.board}`, queue = this.waiting.get(key)!;
        queue.splice(queue.indexOf(journey), 1);
        if (queue.length === 0) this.waiting.delete(key);
        journey.refused = [{ input: { to: hop.to, route: hop.route }, code: "no_way" }];
        this.arrive(journey, hop.from, tick, undefined, tick);
      } else if (!journey.hop && journey.place !== undefined && tick >= journey.due) this.decide(journey, tick);
    }
  }

  /** Groups whose walks ended this tick stand at their place and decide from the next tick. */
  afterWalk(owners: readonly number[], tick: number): void {
    for (const owner of owners) {
      const journey = this.journeys[owner]!, hop = journey.hop;
      if (hop?.kind !== "walk") continue;
      const done = hop.legs?.shift();
      if (done?.profile !== undefined && hop.legs!.length > 0) this.park(journey, done.to);
      if (hop.legs && hop.legs.length > 0) this.launch(journey, hop.legs[0]!);
      else this.arrive(journey, hop.to, tick, hop.through, tick + 1);
    }
  }

  /** Members who finished a trip this tick by main mode, and vehicles parked by place and profile; trips reset as read. */
  takeTrips(): { trips: Record<string, number>; parked: Record<string, Record<string, number>> } {
    return { trips: this.tally.take(), parked: Object.fromEntries(Object.entries(this.parkedAt).map(([place, row]) => [place, { ...row }])) };
  }
  private launch(journey: Journey, leg: FlowLeg): void {
    const flows = leg.profile === undefined ? this.world.flows : this.world.rideFlows!.get(leg.profile)!;
    if (leg.profile !== undefined) this.park(journey, undefined);
    flows.launch(journey.id, journey.members.length, leg.route, leg.speed, this.world.spacing, journey.index);
  }
  private park(journey: Journey, place: string | undefined): void {
    const count = journey.members.length, ride = journey.ride!;
    const shift = (at: string, n: number): void => {
      const row = this.parkedAt[at] ??= {};
      row[ride] = (row[ride] ?? 0) + n;
      if (row[ride] === 0) delete row[ride];
      if (Object.keys(row).length === 0) delete this.parkedAt[at];
    };
    if (journey.parked !== undefined) shift(journey.parked, -count);
    journey.parked = place;
    if (place !== undefined) shift(place, count);
  }

  /** People standing at each place, and people on their way but not walking a link (less those out on an outing while their own group walks one). */
  counts(): { at: Record<string, number>; travelling: number } {
    return this.census.counts();
  }
  private stopId(line: string, index: number) { return this.world.simfile.services?.[line]?.stops[index]?.id; }

  exchange(runs: Iterable<CrowdRun>, free: (run: CrowdRun) => number, tick: number): void {
    for (const run of runs) {
      if (run.moving) continue;
      const aboard = this.riding.get(run.id);
      if (aboard) {
        const staying = aboard.filter((journey) => {
          const hop = journey.hop as Extract<Hop, { kind: "ride" }>;
          if (run.index !== hop.ride.alight && !run.closed) return true;
          const stop = this.stopId(run.line, run.index);
          for (const index of journey.members) {
            const member = memberId(journey.roster.cohort, index);
            run.passengers.delete(member);
            if (stop && this.onTransit) this.onTransit("service.alighted", member, run.line, run.id, stop);
          }
          // A body going out of service sets its riders down; they make the rest of the way in the ride's time.
          journey.hop = { kind: "exit", to: hop.to, until: tick + hop.ride.exit + (run.index === hop.ride.alight ? 0 : this.rideTicks(hop.ride.line, run.index, hop.ride.alight)) };
          this.follow(journey);
          return false;
        });
        if (staying.length > 0) this.riding.set(run.id, staying);
        else this.riding.delete(run.id);
      }
      if (run.closed) continue;
      const key = `${run.line}\u0000${run.index}`, queue = this.waiting.get(key);
      let seats = queue ? free(run) : 0;
      while (queue && queue.length > 0 && seats > 0) {
        const first = queue[0]!, hop = first.hop as Extract<Hop, { from: string }>;
        const journey = first.members.length > seats ? this.split(first, seats) : queue.shift()!;
        const stop = this.stopId(run.line, run.index);
        for (const index of journey.members) {
          const member = memberId(journey.roster.cohort, index);
          run.passengers.add(member);
          if (stop && this.onTransit) this.onTransit("service.boarded", member, run.line, run.id, stop);
        }
        seats -= journey.members.length;
        journey.hop = { kind: "ride", to: hop.to, ride: hop.ride, run: run.id };
        this.follow(journey);
        const riders = this.riding.get(run.id);
        if (riders) riders.push(journey);
        else this.riding.set(run.id, [journey]);
      }
      if (queue && queue.length === 0) this.waiting.delete(key);
    }
  }
  private rideTicks(line: string, from: number, to: number): number {
    const travel = this.lines.get(line)!.travel;
    let ticks = 0;
    for (let i = from; i !== to; i = (i + 1) % travel.length) ticks += travel[i]!;
    return ticks;
  }

  /** The first `seats` members board as a group of their own; the rest keep their place in the queue. */
  private split(journey: Journey, seats: number): Journey {
    journey.splits += 1;
    const part: Journey = {
      ...journey, id: `${journey.id}/${journey.splits}`, members: journey.members.slice(0, seats), agenda: journey.agenda.clone(),
      store: { ...(journey.store.habit && { habit: new Map(journey.store.habit) }) }, refused: undefined, splits: 0, index: this.journeys.length
    };
    journey.members = journey.members.slice(seats);
    this.journeys.push(part);
    if (!part.outing) for (const member of part.members) part.roster.own[member] = part;
    this.follow(journey);
    return part;
  }
  private arrive(journey: Journey, place: string, tick: number, through: string[] | undefined, due: number): void {
    journey.hop = undefined;
    journey.place = place;
    this.tally.arrive(journey, place);
    journey.agenda.arrive(place, tick * this.world.secondsPerTick, through);
    journey.due = this.demand?.rest(journey, tick) ? Infinity : due;
    this.follow(journey);
  }
  private decide(journey: Journey, tick: number): void {
    const { secondsPerTick: spt, travelOptions, seed } = this.world;
    const planner = journey.planner;
    // Its act lands at this tick: it decides as at the end of the last one.
    if (planner && !planner.currentView()) { journey.due = tick + 1; this.follow(journey); return; }
    const decideTick = Math.max(0, tick - 1), simTime = decideTick * spt, place = journey.place!;
    journey.agenda.advance(simTime, place);
    const map: PublicMap = { secondsPerTick: spt, options: (from, to, through) => this.options(journey, from, to, through) };
    const access: PlannerAccess | undefined = planner && {
      modes: this.modes, ask: (input) => planner.planForPolicy(journey.leader, place, decideTick, input)?.answer ?? null
    };
    const decision = decideGoalSeeker(journey.policy, map, {
      now: { tick: tick - 1, sim_time: simTime, day: dayOf(simTime) },
      senses: { "sense:here": { place }, "sense:agenda": journey.agenda.snapshot() },
      notices: [], due: true, refused: journey.refused ?? [], affordances: GO
    }, journey.store, (key) => drawUnitForKey(`${seed.trim()}:flow:${journey.id}:${key}`), access);
    journey.refused = undefined;
    const act = decision.acts[0];
    if (act) { this.start(journey, act.input, tick); return; }
    const change = Math.ceil(journey.agenda.nextChange() / spt - 1e-9);
    journey.due = Math.max(tick + 1, Math.min(change, decision.next ?? Infinity) + 1);
    this.follow(journey);
  }

  /** The ways a group may go; a riding group's derived way is its ride, else a walk at walking speed. */
  private options(journey: Journey, from: string, to: string, through?: Parameters<PublicMap["options"]>[2]): TravelOption[] {
    const options = this.world.travelOptions([journey.leader], from, to, through, journey.ride !== undefined).map((entry) => entry.option);
    if (journey.ride === undefined) return options;
    const derived = this.world.rides!.derived(journey.ride, from, to, journey.parked, !!through?.length);
    return [...options.filter((option) => option.key !== DERIVED_WALK && !option.transferTo), ...derived ? [derived] : []];
  }
  private start(journey: Journey, input: GoInput, tick: number): void {
    const from = journey.place!, route = input.route ?? DERIVED_WALK, to = input.to;
    if (journey.ride !== undefined && route === DERIVED_WALK) { this.startRide(journey, input, tick); return; }
    const travel = this.world.travelOptions([journey.leader], from, to, input.through, route !== DERIVED_WALK).find((entry) => entry.option.key === route)?.travel;
    if (!travel) {
      journey.refused = [{ input, code: "no_way" }];
      journey.due = tick + 1;
      this.follow(journey);
      return;
    }
    const ride = travel.ride && !("blocked" in travel.ride) ? travel.ride : undefined;
    if (!ride && this.demand?.defer(journey, tick)) return this.arm(journey);
    const walk = ride ? undefined : this.world.walkRoute(from, to);
    if (walk && this.demand?.defer(journey, tick, walk.route)) return this.arm(journey);
    journey.place = undefined;
    this.tally.leg(journey, travel.mode ?? "walk");
    const ticks = Math.max(1, travel.ticks);
    if (ride) {
      const [board, alight, access, exit] = travel.reverse ? [ride.alight, ride.board, ride.exit_ticks, ride.access_ticks] : [ride.board, ride.alight, ride.access_ticks, ride.exit_ticks];
      const stops = this.lines.get(ride.line)?.index;
      const boardAt = stops?.get(board), alightAt = stops?.get(alight);
      journey.hop = this.boarding && boardAt !== undefined && alightAt !== undefined
        ? { kind: "access", to, from, route, ride: { line: ride.line, board: boardAt, alight: alightAt, exit }, until: tick + access }
        : { kind: "timed", to, until: tick + ticks };
      this.follow(journey);
      return;
    }
    const through = input.through?.map((entry) => typeof entry === "string" ? entry : entry.at);
    if (walk && walk.route.length >= 2) {
      this.world.flows.launch(journey.id, journey.members.length, walk.route, walk.metres / ticks, this.world.spacing, journey.index);
      journey.hop = { kind: "walk", to, ...(through && { through }) };
    } else journey.hop = { kind: "timed", to, until: tick + ticks, ...(through && { through }) };
    this.follow(journey);
  }

  /** A riding group's derived way: its ride when its vehicles can make it, else a walk. */
  private startRide(journey: Journey, input: GoInput, tick: number): void {
    const through = input.through?.map((entry) => typeof entry === "string" ? entry : entry.at);
    if (input.mode === "walk" && this.demand?.defer(journey, tick)) return this.arm(journey);
    const trip = this.world.rides!.legs(journey.ride!, input.mode, journey.place!, input.to, journey.parked, !!through);
    if (!trip) {
      journey.refused = [{ input, code: "no_way" }];
      journey.due = tick + 1;
      this.follow(journey);
      return;
    }
    if (this.demand?.deferRide(journey, tick, trip.legs)) return this.arm(journey);
    journey.place = undefined;
    this.tally.leg(journey, trip.mode);
    journey.hop = { kind: "walk", to: input.to, legs: trip.legs, ...(through && { through }) };
    this.launch(journey, trip.legs[0]!);
    this.follow(journey);
  }
  private arm(journey: Journey): void {
    const hop = journey.hop;
    let when = hop && "until" in hop ? hop.until : !hop && journey.place !== undefined ? journey.due : undefined;
    // A resting visit has no scheduled decision. The demand pool releases it on a later tick.
    if (when === undefined || !Number.isFinite(when)) { this.armed[journey.index] = undefined; return; }
    if (when <= this.processed && !this.passing) when = this.processed + 1;
    // This tick's list was already taken. The next tick is the one the old full scan would have used.
    if (this.armed[journey.index] === when) when = this.wakeAt.has(when) ? when : this.processed + 1;
    if (this.armed[journey.index] === when) return;
    this.armed[journey.index] = when;
    let bucket = this.wakeAt.get(when);
    if (!bucket) this.wakeAt.set(when, bucket = []);
    bucket.push(journey);
  }

  private follow(journey: Journey): void {
    this.census.update(journey);
    this.observer?.changed(journey);
    this.arm(journey);
  }
}
