// Travelling groups. A group decides with the same goal rule a person uses (its leader's agenda,
// time over mode preference, its planner when it has one), walks the links as a count, waits at
// the stop, boards real bodies up to their capacity (the rest wait for the next one), rides and
// alights. Nothing here reads a camera, so the same groups board whether watched or not.

import { drawUnitForKey } from "../kernel/stochastic.js";
import { holderAccessProfile } from "../schema/access.js";
import { ActorAgenda } from "./goal-agenda.js";
import { compileGoalSeeker, decideGoalSeeker, type PlannerAccess, type PublicMap } from "./goal-seeker.js";
import { dayOf } from "./goal-time.js";
import { DERIVED_WALK, type GoInput, type TravelOption } from "./goal-types.js";
import type { CrowdRun, Hop, Journey, JourneyWorld, ServiceCrowd } from "./group-flow-journey-types.js";
import type { FlowLeg } from "./group-flow-rides.js";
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
  private readonly cohorts = new Set<string>();
  /** Each member's own group, which an outing takes its members out of while it is away. */
  private readonly own = new Map<string, Journey>();
  /** Journeys whose hop or decision falls on this tick. Stale entries are skipped. */
  private readonly wakeAt = new Map<number, Journey[]>();
  private readonly armed = new WeakMap<Journey, number>();
  /** Member currently away with an outing, so the own group's move can retarget that subtraction. */
  private readonly away = new Map<string, Journey>();
  private readonly stamp = new WeakMap<Journey, { travel: number; at: Record<string, number>; claimed: readonly string[] }>();
  private readonly at: Record<string, number> = {};
  private travelling = 0;
  /** Last tick `beforeWalk` started. A wake at or before it, raised outside that pass, moves to the next tick. */
  private processed = -1;
  private passing = false;
  private readonly tally: TripTally;
  private readonly parkedAt: Record<string, Record<string, number>> = {};
  /** Whether service bodies board these riders. Without them a ride takes its declared ticks. */
  boarding = false;
  /** Optional ledger hook when crowd members board or alight a service body. */
  onTransit?: (kind: "service.boarded" | "service.alighted", agent: string, line: string, body: string, stop: string) => void;

  constructor(private readonly world: JourneyWorld, specs: readonly FlowGroupSpec[]) {
    const { simfile, members } = world;
    this.tally = new TripTally(new Set([...Object.values(simfile.services ?? {}).flatMap((line) => line.stops.map((stop) => stop.id)),
      ...Object.values(simfile.routes).flatMap((route) => route.ride ? [route.from, route.to] : [])]));
    for (const [id, line] of Object.entries(simfile.services ?? {}))
      this.lines.set(id, { index: new Map(line.stops.map((stop, i) => [stop.id, i])), travel: line.stops.map((stop) => stop.travel_ticks) });
    this.modes = [...new Set(["walk", ...Object.keys(simfile.movement_profiles ?? {}),
      ...Object.values(simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])])].sort();
    for (const spec of specs) {
      const setup = members.setup(spec.leader)!;
      const policy = simfile.policies![members.cohort(setup.cohort)!.policy]!;
      if (policy.kind !== "goal_seeker") continue;
      this.cohorts.add(setup.cohort);
      const agenda = spec.goals ? new ActorAgenda(spec.goals)
        : new ActorAgenda(members.goals(setup.cohort), (goal, day) => members.goalOn(setup, goal.index, day), members.agendaLead(setup));
      const journey: Journey = {
        id: spec.id, leader: spec.leader, members: spec.members, agenda, store: { habit: new Map() }, place: spec.start,
        policy: compileGoalSeeker(policy, { ...(setup.margin !== undefined && { margin: setup.margin }), ...(setup.learn !== undefined && { learn: setup.learn }) }),
        ...(policy.planner !== undefined && { planner: world.planners.get(policy.planner) }),
        due: 0, refused: [], splits: 0, outing: spec.goals !== undefined, ...(spec.goals !== undefined && { home: spec.start }),
        index: this.journeys.length
      };
      const own = holderAccessProfile(simfile, members.cohort(setup.cohort)!);
      if (own !== undefined && world.rideFlows?.has(own)) journey.ride = own;
      this.journeys.push(journey);
      if (!journey.outing) for (const member of spec.members) this.own.set(member, journey);
    }
    for (const journey of this.journeys) this.follow(journey);
  }

  get size(): number { return this.journeys.length; }

  /** Whether a member travels in a group here: its rides are counts, with no trip of its own to withhold. */
  carries(member: string): boolean { return this.cohorts.has(this.world.members.cohortOf(member) ?? ""); }

  /** Ends timed legs, gives up long waits and decides for groups standing at a place, before walks step. */
  beforeWalk(tick: number): void {
    this.processed = tick;
    this.passing = true;
    const giveUp = Math.ceil(WAIT_GIVE_UP_SECONDS / this.world.secondsPerTick);
    for (let guard = 0; guard < 4; guard += 1) {
      const due = this.wakeAt.get(tick);
      if (!due) break;
      this.wakeAt.delete(tick);
      this.wakeDue(due, tick, tick, giveUp);
    }
    this.passing = false;
  }

  private wakeDue(due: readonly Journey[], scheduled: number, tick: number, giveUp: number): void {
    for (let n = 0; n < due.length; n += 1) {
      const journey = due[n]!;
      if (this.armed.get(journey) !== scheduled) continue;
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
        journey.refused.push({ input: { to: hop.to, route: hop.route }, code: "no_way" });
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
    const at: Record<string, number> = {};
    for (const [place, count] of Object.entries(this.at)) if (count > 0) at[place] = count;
    return { at, travelling: this.travelling };
  }

  private stopId(line: string, index: number): string | undefined {
    return this.world.simfile.services?.[line]?.stops[index]?.id;
  }

  exchange(runs: Iterable<CrowdRun>, free: (run: CrowdRun) => number, tick: number): void {
    for (const run of runs) {
      if (run.moving) continue;
      const aboard = this.riding.get(run.id);
      if (aboard) {
        const staying = aboard.filter((journey) => {
          const hop = journey.hop as Extract<Hop, { kind: "ride" }>;
          if (run.index !== hop.ride.alight && !run.closed) return true;
          const stop = this.stopId(run.line, run.index);
          for (const member of journey.members) {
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
        for (const member of journey.members) {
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
      store: { habit: new Map(journey.store.habit) }, refused: [], splits: 0, index: this.journeys.length
    };
    journey.members = journey.members.slice(seats);
    this.journeys.push(part);
    if (!part.outing) for (const member of part.members) this.own.set(member, part);
    this.follow(journey);
    return part;
  }

  private arrive(journey: Journey, place: string, tick: number, through: string[] | undefined, due: number): void {
    journey.hop = undefined;
    journey.place = place;
    this.tally.arrive(journey, place);
    journey.agenda.arrive(place, tick * this.world.secondsPerTick, through);
    journey.due = due;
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
      senses: { "sense:here": { place }, "sense:agenda": journey.agenda.observe() },
      notices: [], due: true, refused: journey.refused.splice(0), affordances: GO
    }, journey.store, (key) => drawUnitForKey(`${seed.trim()}:flow:${journey.id}:${key}`), access);
    const act = decision.acts[0];
    if (act) { this.start(journey, act.input, tick); return; }
    const change = Math.ceil(journey.agenda.nextChange() / spt - 1e-9);
    journey.due = Math.max(tick + 1, Math.min(change, decision.next ?? Infinity) + 1);
    this.follow(journey);
  }

  /** The ways a group may go; a riding group's derived way is its ride, else a walk at walking speed. */
  private options(journey: Journey, from: string, to: string, through?: Parameters<PublicMap["options"]>[2]): TravelOption[] {
    const options = this.world.travelOptions([journey.leader], from, to, through).map((entry) => entry.option);
    if (journey.ride === undefined) return options;
    const derived = this.world.rides!.derived(journey.ride, from, to, journey.parked, !!through?.length);
    return [...options.filter((option) => option.key !== DERIVED_WALK && !option.transferTo), ...derived ? [derived] : []];
  }

  private start(journey: Journey, input: GoInput, tick: number): void {
    const from = journey.place!, route = input.route ?? DERIVED_WALK, to = input.to;
    if (journey.ride !== undefined && route === DERIVED_WALK) { this.startRide(journey, input, tick); return; }
    const travel = this.world.travelOptions([journey.leader], from, to, input.through).find((entry) => entry.option.key === route)?.travel;
    if (!travel) {
      journey.refused.push({ input, code: "no_way" });
      journey.due = tick + 1;
      this.follow(journey);
      return;
    }
    journey.place = undefined;
    this.tally.leg(journey, travel.mode ?? "walk");
    const ticks = Math.max(1, travel.ticks);
    const ride = travel.ride && !("blocked" in travel.ride) ? travel.ride : undefined;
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
    const walk = this.world.walkRoute(from, to);
    if (walk && walk.route.length >= 2) {
      this.world.flows.launch(journey.id, journey.members.length, walk.route, walk.metres / ticks, this.world.spacing, journey.index);
      journey.hop = { kind: "walk", to, ...(through && { through }) };
    } else journey.hop = { kind: "timed", to, until: tick + ticks, ...(through && { through }) };
    this.follow(journey);
  }

  /** A riding group's derived way: its ride when its vehicles can make it, else a walk. */
  private startRide(journey: Journey, input: GoInput, tick: number): void {
    const through = input.through?.map((entry) => typeof entry === "string" ? entry : entry.at);
    const trip = this.world.rides!.legs(journey.ride!, input.mode, journey.place!, input.to, journey.parked, !!through);
    if (!trip) {
      journey.refused.push({ input, code: "no_way" });
      journey.due = tick + 1;
      this.follow(journey);
      return;
    }
    journey.place = undefined;
    this.tally.leg(journey, trip.mode);
    journey.hop = { kind: "walk", to: input.to, legs: trip.legs, ...(through && { through }) };
    this.launch(journey, trip.legs[0]!);
    this.follow(journey);
  }

  /** The tick this journey next needs, or none while a walk or a ride will wake it. */
  private wakeTick(journey: Journey): number | undefined {
    const hop = journey.hop;
    if (hop && (hop.kind === "timed" || hop.kind === "exit" || hop.kind === "access" || hop.kind === "wait")) return hop.until;
    if (!hop && journey.place !== undefined) return journey.due;
    return undefined;
  }

  private arm(journey: Journey): void {
    let when = this.wakeTick(journey);
    if (when === undefined) { this.armed.delete(journey); return; }
    if (when <= this.processed && !this.passing) when = this.processed + 1;
    // This tick's list was already taken. The next tick is the one the old full scan would have used.
    if (this.armed.get(journey) === when) when = this.wakeAt.has(when) ? when : this.processed + 1;
    if (this.armed.get(journey) === when) return;
    this.armed.set(journey, when);
    let bucket = this.wakeAt.get(when);
    if (!bucket) this.wakeAt.set(when, bucket = []);
    bucket.push(journey);
  }

  private placed(place: string, count: number): void {
    const next = (this.at[place] ?? 0) + count;
    if (next === 0) delete this.at[place];
    else this.at[place] = next;
  }

  /** Drops the last published count for one journey and publishes the one its state gives now. */
  private follow(journey: Journey): void {
    const outings = new Set<Journey>();
    if (!journey.outing) for (const member of journey.members) {
      const outing = this.away.get(member);
      if (outing) outings.add(outing);
    }
    this.reapply(journey);
    for (const outing of outings) this.reapply(outing);
    this.arm(journey);
  }

  private reapply(journey: Journey): void {
    const prev = this.stamp.get(journey);
    if (prev) {
      this.travelling -= prev.travel;
      for (const [place, count] of Object.entries(prev.at)) this.placed(place, -count);
      for (const member of prev.claimed) if (this.away.get(member) === journey) this.away.delete(member);
    }
    const count = journey.members.length;
    const at: Record<string, number> = {};
    let travel = 0;
    const hop = journey.hop;
    if (hop) { if (hop.kind !== "walk") travel += count; }
    else if (journey.place !== undefined && (!journey.outing || journey.place !== journey.home)) at[journey.place] = (at[journey.place] ?? 0) + count;
    const home = !journey.outing || (!hop && journey.place === journey.home);
    const claimed: string[] = [];
    if (!home) {
      for (const member of journey.members) {
        claimed.push(member);
        this.away.set(member, journey);
        const own = this.own.get(member);
        if (!own) continue;
        if (own.hop) travel -= 1;
        else if (own.place !== undefined) at[own.place] = (at[own.place] ?? 0) - 1;
      }
    }
    this.travelling += travel;
    for (const [place, n] of Object.entries(at)) this.placed(place, n);
    this.stamp.set(journey, { travel, at, claimed });
  }
}
