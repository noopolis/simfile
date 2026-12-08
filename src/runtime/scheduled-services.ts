import type { BodyPose, BodySpec, ClearanceCourse, NavigationGates, RideSpec, ServiceSpec } from "../schema/movement.js";
import { advanceCoarseServiceRuns, advanceServiceRuns, stepServicePassengers, StopWaitQueues, updateCoarseServicePassenger, type ServiceWaitEntry } from "./coarse-services.js";
import { FootJourney, footFields, footMotion, footSlices, setFoot, type FootInterval } from "./foot-journey.js";
import type { ServiceCrowd } from "./group-flow-journeys.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { BodySample, FootPose, TransitState } from "./types.js";

interface Line {
  spec: ServiceSpec;
  index: Map<string, number>;
  offsets: number[];
  duration: number;
  hours?: { from: number; to: number; depot: number };
}
const daySeconds = 86400;
const stopStandPose = (line: Line, stopIndex: number): BodyPose | undefined => {
  const row = line.spec.stops[stopIndex]?.path?.[0];
  if (!row || row.length < 5) return undefined;
  return [row[1], row[2], row[3], row[4]];
};
const secondsOf = (time: string) => Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60;
// A service with hours runs from their start until their end, wrapping past midnight.
function open(line: Line, simTime?: number): boolean {
  if (!line.hours || simTime === undefined) return true;
  const t = ((simTime % daySeconds) + daySeconds) % daySeconds, { from, to } = line.hours;
  return from < to ? t >= from && t < to : t >= from || t < to;
}
interface Run {
  id: string;
  line: string;
  lapStop: number;
  visitedLapStop: boolean;
  index: number;
  lap: number;
  since: number;
  moving: boolean;
  fraction: number;
  motion?: { origin: number; steps: number[] };
  passengers: Set<string>;
  closed?: boolean;
  parked?: boolean;
}
interface Booking {
  binding: RideSpec;
  board: number;
  alight: number;
  duration: number;
  departure: number;
  exit?: number;
  reverse: boolean;
  walk?: FootJourney;
  run?: Run;
}
interface Transition extends Partial<FootPose> {
  kind: "service.boarded" | "service.alighted";
  causes?: readonly string[];
  agent: string;
  body: string;
  service: string;
  stop: string;
}

export class ScheduledServices {
  private readonly lines = new Map<string, Line>();
  private readonly runs = new Map<string, Run>();
  private readonly bookings = new Map<string, Booking>();
  // The last tick a run left each stop, so bodies leaving stalls take the bay one at a time.
  private readonly departures = new Map<string, number>();
  private readonly groupBoardings = new Map<string, { run: Run | null; allowed: Set<string>; waitCompanion?: boolean }>();
  private readonly groupReserved = new Map<string, Set<string>>();
  private readonly waitQueues = new StopWaitQueues();
  groups?: LinkedGroups;
  /** Riders travelling as counts, who alight and board standing bodies just before bodies leave. */
  crowd?: ServiceCrowd;
  readonly transitions: Transition[] = [];

  constructor(services: Record<string, ServiceSpec>, bodies: Record<string, BodySpec>,
    private readonly navigation?: NavigationWorld) {
    for (const [id, spec] of Object.entries(services)) {
      const offsets: number[] = [];
      let duration = 0;
      for (const stop of spec.stops) { offsets.push(duration); duration += stop.travel_ticks; }
      const index = new Map(spec.stops.map((s, i) => [s.id, i]));
      const hours = spec.hours && { from: secondsOf(spec.hours.from), to: secondsOf(spec.hours.to), depot: index.get(spec.hours.depot)! };
      this.lines.set(id, { spec, offsets, duration, index, ...(hours && { hours }) });
    }
    for (const id of Object.keys(bodies).sort()) {
      const assignment = bodies[id].service;
      if (!assignment) continue;
      const line = this.lines.get(assignment.line)!;
      const start = line.index.get(assignment.start)!;
      const lapStop = line.spec.terminal ? line.index.get(line.spec.terminal)! : start;
      this.runs.set(id, { id, line: assignment.line, lapStop, visitedLapStop: start === lapStop, index: start, lap: 0, since: 0,
        moving: false, fraction: 0, passengers: new Set() });
    }
  }

  private travelTime(line: Line, from: number, to: number): number {
    const distance = line.offsets[to] - line.offsets[from];
    return distance < 0 ? distance + line.duration : distance;
  }

  register(binding: RideSpec, reverse: boolean, riders: string[], tick: number, transit: Map<string, TransitState>, causes: readonly string[]): void {
    const trip = reverse ? { ...binding, board: binding.alight, alight: binding.board,
      access_ticks: binding.exit_ticks, exit_ticks: binding.access_ticks, access: binding.exit, exit: binding.access } : binding;
    const line = this.lines.get(trip.line)!;
    const board = line.index.get(trip.board)!, alight = line.index.get(trip.alight)!;
    const duration = this.travelTime(line, board, alight);
    const registered: { id: string; booking: Booking; state: TransitState }[] = [];
    for (const id of riders) {
      const booking: Booking = { binding: trip, board, alight, duration, departure: tick, reverse };
      if (trip.access) booking.walk = new FootJourney(this.navigation!, trip.access, reverse, trip.access_ticks, id, "wait");
      this.waitQueues.remove(id);
      this.bookings.set(id, booking);
      const state = transit.get(id)!;
      Object.assign(state, { service: trip.line, board: trip.board, alight: trip.alight,
        departedAt: tick, stage: "access", stageProgress: 0, progress: 0 });
      registered.push({ id, booking, state });
    }
    this.clearGroupBoardings();
    const coarse = !!this.navigation?.coarseMode;
    for (const { id, booking, state } of registered) {
      if (coarse) this.updateCoarseOne(id, booking, state, tick, transit, true, causes);
      else this.updatePassenger(id, booking, state, tick, transit, true, causes);
    }
  }

  private clearGroupBoardings(): void { this.groupBoardings.clear(); this.groupReserved.clear(); }
  private occupiedSeats(run: Run): number { return run.passengers.size + (this.groupReserved.get(run.id)?.size ?? 0); }

  private selectBoardingRun(id: string, booking: Booking, here: Run[], capacity: number | undefined, tick: number,
    transit: ReadonlyMap<string, TransitState>): { run?: Run; waitCompanion?: boolean } {
    const group = this.groups?.groupOf(id);
    if (!group || !group.linked.has(id)) {
      return { run: here.find(r => capacity === undefined || this.occupiedSeats(r) < capacity) };
    }
    const key = `${group.spec.id}\u0000${booking.binding.line}\u0000${booking.board}\u0000${booking.alight}`;
    let decision = this.groupBoardings.get(key);
    if (!decision) {
      const booked = group.spec.members.filter((m) => {
        if (!group.linked.has(m)) return false;
        const b = this.bookings.get(m);
        const st = transit.get(m);
        return b && st && b.binding.line === booking.binding.line && b.board === booking.board && b.alight === booking.alight
          && (st.stage === "access" || st.stage === "waiting");
      });
      const ready = booked.filter((m) => {
        if (m === id) return true;
        const b = this.bookings.get(m)!;
        const st = transit.get(m)!;
        return st.stage === "waiting" || (b.walk ? b.walk.done : tick - b.departure >= b.binding.access_ticks);
      });
      const readySet = new Set(ready);
      const lagging = booked.filter((m) => !readySet.has(m));
      if (lagging.length > 0 && group.spec.split !== "on_wait") {
        decision = { run: null, allowed: new Set(), waitCompanion: true };
      } else if (capacity === undefined) {
        const chosen = here[0] ?? null;
        if (chosen && lagging.length > 0) this.groups!.splitMembers(group.spec.id, lagging, "wait", tick, booking.binding.board);
        decision = { run: chosen, allowed: chosen ? readySet : new Set() };
      } else {
        const fitsAll = here.find((r) => capacity - this.occupiedSeats(r) >= ready.length);
        if (fitsAll) {
          if (lagging.length > 0) this.groups!.splitMembers(group.spec.id, lagging, "wait", tick, booking.binding.board);
          decision = { run: fitsAll, allowed: readySet };
        } else if (group.spec.split === "on_capacity") {
          const partial = here.find((r) => capacity - this.occupiedSeats(r) > 0);
          if (partial) {
            const seats = capacity - this.occupiedSeats(partial);
            const boarding = ready.slice(0, seats), overflow = ready.slice(seats);
            if (overflow.length > 0) this.groups!.splitMembers(group.spec.id, overflow, "capacity", tick, booking.binding.board);
            decision = { run: partial, allowed: new Set(boarding) };
          } else decision = { run: null, allowed: new Set() };
        } else decision = { run: null, allowed: new Set() };
      }
      if (decision.run && decision.allowed.size > 0) {
        let reserved = this.groupReserved.get(decision.run.id);
        if (!reserved) { reserved = new Set(); this.groupReserved.set(decision.run.id, reserved); }
        for (const m of decision.allowed) if (!decision.run.passengers.has(m)) reserved.add(m);
      }
      this.groupBoardings.set(key, decision);
    }
    const chosen = decision.allowed.has(id) ? decision.run ?? undefined : undefined;
    if (!chosen) return { waitCompanion: decision.waitCompanion };
    this.groupReserved.get(chosen.id)?.delete(id);
    if (capacity !== undefined && chosen.passengers.size >= capacity) return { waitCompanion: decision.waitCompanion };
    return { run: chosen, waitCompanion: decision.waitCompanion };
  }

  private updatePassenger(id: string, booking: Booking, state: TransitState, tick: number, transit: ReadonlyMap<string, TransitState>,
    allowBoarding = true, causes?: readonly string[], carried?: { previous: number; footInterval?: FootInterval }): { previous: number; footInterval?: FootInterval } {
    const trip = booking.binding, line = this.lines.get(trip.line)!;
    delete state.exitBody;
    const previous = carried ? carried.previous : (state.progress ?? 0);
    const ridingMotion = state.stage === "riding" && booking.run?.motion;
    let footInterval: FootInterval | undefined = carried?.footInterval;
    let footOffset = 0, footDuration = trip.access_ticks;
    if (state.stage === "access") {
      if (booking.walk) {
        if (tick !== booking.departure) footInterval = booking.walk.advance(footSlices);
        setFoot(state, footInterval?.pose ?? booking.walk.pose);
      }
      if (booking.walk ? booking.walk.done : tick - booking.departure >= trip.access_ticks) {
        state.stage = "waiting";
        this.waitQueues.enqueue(trip.line, booking.board, id, tick);
      }
    } else if (state.stage === "waiting" && booking.walk && !carried) setFoot(state, booking.walk.pose);
  else if (state.stage === "waiting" && !state.at) {
      const pose = stopStandPose(line, booking.board);
      if (pose) state.at = pose;
    } else if (state.stage === "egress" && !state.at && !booking.walk) {
      const pose = stopStandPose(line, booking.alight);
      if (pose) state.at = pose;
    }
    if (state.stage === "waiting" && allowBoarding) {
      this.waitQueues.enqueue(trip.line, booking.board, id, tick);
      const here = [...this.runs.values()].filter(r => r.line === trip.line && !r.moving && !r.closed && r.index === booking.board);
      const { run, waitCompanion } = this.selectBoardingRun(id, booking, here, line.spec.capacity, tick, transit);
      // Full while a full vehicle stands at the stop; waiting again once it has gone.
      if (!run && here.length && !waitCompanion) state.full = true;
      else delete state.full;
      if (run) {
        booking.run = run;
        state.stage = "riding"; state.body = run.id;
        run.passengers.add(id);
        this.waitQueues.remove(id);
        this.transitions.push({ kind: "service.boarded", causes, agent: id, service: trip.line, body: run.id, stop: trip.board, ...footFields(state) });
        setFoot(state);
        booking.walk?.release();
        delete booking.walk;
      }
    }
    if (state.stage === "riding" && !booking.run!.moving && booking.run!.index === booking.alight) {
      const run = booking.run!;
      if (trip.exit && !booking.walk) {
        booking.walk = new FootJourney(this.navigation!, trip.exit, booking.reverse, trip.exit_ticks, id, "rest");
        booking.exit = tick;
      }
      if (booking.walk) {
        if (tick !== booking.exit) footInterval = booking.walk.advance(footSlices);
        setFoot(state, footInterval?.pose ?? booking.walk.pose);
      }
      if (!state.awaitingEntry) {
        if (this.navigation?.feet) state.exitBody = run.id;
        this.transitions.push({ kind: "service.alighted", agent: id, service: trip.line, body: run.id, stop: trip.alight,
          ...footFields(state) });
        run.passengers.delete(id);
        delete state.body;
        state.stage = "egress";
        booking.exit ??= tick;
      }
    }
    let completed = 0;
    if (state.stage === "access") {
      completed = booking.walk ? booking.walk.progress * trip.access_ticks : tick - booking.departure;
      state.stageProgress = completed / trip.access_ticks;
    } else if (state.stage === "waiting") {
      completed = trip.access_ticks;
      state.stageProgress = 0;
    } else if (state.stage === "riding") {
      const run = booking.run!;
      const travelled = this.travelTime(line, booking.board, run.index) + run.fraction * line.spec.stops[run.index].travel_ticks;
      state.stageProgress = travelled / booking.duration;
      completed = trip.access_ticks + travelled;
    } else {
      if (booking.walk && tick !== booking.exit) {
        footInterval ??= booking.walk.advance(footSlices);
        footOffset = trip.access_ticks + booking.duration;
        footDuration = trip.exit_ticks;
        setFoot(state, footInterval.pose);
      }
      const elapsed = booking.walk ? booking.walk.progress * trip.exit_ticks : Math.min(trip.exit_ticks, tick - booking.exit!);
      state.stageProgress = trip.exit_ticks ? elapsed / trip.exit_ticks : 1;
      completed = trip.access_ticks + booking.duration + elapsed;
    }
    const total = trip.access_ticks + booking.duration + trip.exit_ticks;
    state.progress = completed / total;
    if (ridingMotion) {
      const start = trip.access_ticks + this.travelTime(line, booking.board, ridingMotion.origin);
      const duration = line.spec.stops[ridingMotion.origin].travel_ticks;
      state.motion = ridingMotion.steps.map(p => (start + duration * p) / total);
    } else if (footInterval) {
      state.motion = footMotion(footInterval).map(p => (footOffset + p * footDuration) / total);
    } else state.motion = [previous, state.progress];
    if (state.stage === "egress" && state.stageProgress === 1) {
      state.arrivalTick = tick;
      this.bookings.delete(id);
      this.waitQueues.remove(id);
    } else state.arrivalTick = tick + Math.max(1, Math.ceil(total - completed));
    return { previous, footInterval };
  }

  /** The walk of a rider still walking to its stop or waiting there, which it can leave the ride from. */
  footOf(id: string, state: TransitState): FootJourney | undefined {
    const booking = this.bookings.get(id);
    return booking?.walk && (state.stage === "access" || state.stage === "waiting") ? booking.walk : undefined;
  }

  /** The rider gives up its ride. */
  leave(id: string): void { this.bookings.delete(id); this.waitQueues.remove(id); }

  /** Prepares active service bookings for `coarse` fidelity by releasing FootTraffic and seeding FIFO queues. */
  enterCoarse(tick: number, transit: ReadonlyMap<string, TransitState>): void {
    this.waitQueues.prune((id) => this.bookings.has(id) && transit.get(id)?.stage === "waiting");
    for (const [id, booking] of this.bookings) {
      booking.walk?.release();
      const state = transit.get(id);
      if (state?.stage === "waiting") this.waitQueues.enqueue(booking.binding.line, booking.board, id, tick);
    }
  }

  handoffSnapshot(): { lines: ReadonlyMap<string, { capacity?: number }>; runs: ReadonlyMap<string, { id: string; line: string; since: number; passengers: ReadonlySet<string>; moving: boolean; fraction: number; nextPath?: ClearanceCourse }>; bookings: ReadonlyMap<string, { walk?: FootJourney; binding: RideSpec }>; waitQueues: [string, readonly ServiceWaitEntry[]][] } {
    const runs = new Map([...this.runs].map(([id, r]) => [id, { ...r, ...(!r.moving && { nextPath: this.lines.get(r.line)!.spec.stops[r.index]!.path }) }]));
    return { lines: new Map([...this.lines].map(([id, l]) => [id, { capacity: l.spec.capacity }])), runs, bookings: this.bookings, waitQueues: this.waitQueues.allQueues() };
  }

  private updateCoarseOne(id: string, booking: Booking, state: TransitState, tick: number, transit: ReadonlyMap<string, TransitState>, allow: boolean, causes?: readonly string[]): void {
    updateCoarseServicePassenger(id, booking, state, this.lines.get(booking.binding.line)!, this.runs, this.bookings, this.waitQueues, this.navigation, tick, transit,
      (l, a, b) => this.travelTime(l as Line, a, b), (actor, b, h, cap, t, tr) => this.selectBoardingRun(actor, b as Booking, h as Run[], cap, t, tr),
      (kind, agent, service, body, stop, c) => this.transitions.push({ kind, agent, service, body, stop, ...(c && { causes: c }) }), allow, causes);
  }

  /** Syncs observer-driven detail for every active rider walk before foot traffic steps. */
  syncDetail(): void { for (const booking of this.bookings.values()) booking.walk?.syncDetail(); }

  /** Syncs timed-opening waits for every active rider walk at `tick`. */
  syncOpenings(tick: number): void { for (const booking of this.bookings.values()) booking.walk?.syncOpening(tick); }

  advance(tick: number, transit: Map<string, TransitState>,
    physicalMotion: (id: string) => number[] | undefined,
    depart: (id: string, from: string, to: string, path: ClearanceCourse, ticks: number, via?: NavigationGates,
      onward?: { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }[]) => boolean,
    skipped: (id: string) => number = () => 0,
    stalled: (id: string) => boolean = () => false,
    simTime?: number,
    park: (id: string) => void = () => {}): void {
    advanceServiceRuns(this.runs, this.lines, tick, (line) => open(line as Line, simTime), (run) => {
      const steps = physicalMotion(run.id);
      if (!steps) return undefined;
      run.motion = { origin: run.index, steps };
      return steps[steps.length - 1];
    }, skipped);
    this.clearGroupBoardings();
    stepServicePassengers(this.bookings, this.waitQueues, transit,
      (id, booking, state) => this.updatePassenger(id, booking, state, tick, transit, false),
      (id, booking, state, allow, carried) => { this.updatePassenger(id, booking, state, tick, transit, allow, undefined, carried); });
    this.departReadyRuns(tick, depart, stalled, park);
  }

  advanceCoarse(tick: number, transit: Map<string, TransitState>,
    bodyProgress: (id: string) => number | undefined,
    depart: (id: string, from: string, to: string, path: ClearanceCourse, ticks: number, via?: NavigationGates,
      onward?: { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }[]) => boolean,
    skipped: (id: string) => number = () => 0,
    stalled: (id: string) => boolean = () => false,
    simTime?: number,
    park: (id: string) => void = () => {}): void {
    advanceCoarseServiceRuns(this.runs, this.lines, this.bookings, this.waitQueues, transit, tick,
      (line) => open(line as Line, simTime), bodyProgress, skipped, () => this.clearGroupBoardings(),
      (id, booking, state, allow) => this.updateCoarseOne(id, booking as Booking, state, tick, transit, allow));
    this.departReadyRuns(tick, depart, stalled, park);
  }

  private departReadyRuns(tick: number,
    depart: (id: string, from: string, to: string, path: ClearanceCourse, ticks: number, via?: NavigationGates,
      onward?: { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }[]) => boolean,
    stalled: (id: string) => boolean,
    park: (id: string) => void): void {
    this.crowd?.exchange(this.runs.values(), (run) => (this.lines.get(run.line)!.spec.capacity ?? Infinity) - this.occupiedSeats(run as Run), tick);
    for (const run of this.runs.values()) {
      if (run.moving) continue;
      const { stops } = this.lines.get(run.line)!.spec, stop = stops[run.index];
      if (tick - run.since < stop.dwell_ticks) continue;
      if ([...run.passengers].some(id => this.bookings.get(id)?.alight === run.index)) continue;
      // Out of hours, a run that has reached its depot empty stays there, parked in its stall.
      if (run.closed && run.index === this.lines.get(run.line)!.hours!.depot && !run.passengers.size) {
        if (!run.parked) park(run.id);
        run.parked = true;
        continue;
      }
      const bay = run.line + "/" + stop.id;
      if (stalled(run.id) && (this.departures.get(bay) ?? -Infinity) >= tick - 1) continue;
      const next = stops[(run.index + 1) % stops.length];
      // Later legs, in order, for when a closure cuts off the next stop.
      const onward = [];
      for (let k = 1; k < stops.length - 1; k++) {
        const leg = stops[(run.index + k) % stops.length];
        if (!leg.via) break;
        onward.push({ to: stops[(run.index + k + 1) % stops.length].id, path: leg.path, via: leg.via, ticks: leg.travel_ticks });
      }
      run.moving = depart(run.id, stop.id, next.id, stop.path, stop.travel_ticks, stop.via, onward);
      if (run.moving) this.departures.set(bay, tick);
    }
  }

  flowMeta(id: string): { service: string; mode: string } | undefined {
    const run = this.runs.get(id); return run ? { service: run.line, mode: this.lines.get(run.line)!.spec.mode } : undefined;
  }

  sample(id: string): Partial<BodySample> | undefined {
    const run = this.runs.get(id);
    if (!run) return;
    const { mode, stops, terminal } = this.lines.get(run.line)!.spec;
    const stop = stops[run.index];
    return { service: run.line, mode, ...(!run.moving && { stop: stop.id }), ...(run.closed && { outOfService: true }),
      ...(!run.moving && stop.id === terminal && { layoverUntil: run.since + stop.dwell_ticks }),
      nextStop: stops[(run.index + 1) % stops.length].id, lap: run.lap,
      passengers: [...run.passengers].sort(), progress: run.fraction };
  }
}
