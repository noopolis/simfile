import type { BodySpec, ClearanceCourse, NavigationGates, RideSpec, ServiceSpec } from "../schema/movement.js";
import { FootJourney, footFields, footMotion, footSlices, setFoot, type FootInterval } from "./foot-journey.js";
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
    for (const id of riders) {
      const booking: Booking = { binding: trip, board, alight, duration, departure: tick, reverse };
      if (trip.access) booking.walk = new FootJourney(this.navigation!, trip.access, reverse, trip.access_ticks, id, "wait");
      this.bookings.set(id, booking);
      const state = transit.get(id)!;
      Object.assign(state, { service: trip.line, board: trip.board, alight: trip.alight,
        departedAt: tick, stage: "access", stageProgress: 0, progress: 0 });
      this.updatePassenger(id, booking, state, tick, causes);
    }
  }

  private updatePassenger(id: string, booking: Booking, state: TransitState, tick: number, causes?: readonly string[]): void {
    const trip = booking.binding, line = this.lines.get(trip.line)!;
    delete state.exitBody;
    const previous = state.progress ?? 0;
    const ridingMotion = state.stage === "riding" && booking.run?.motion;
    let footInterval: FootInterval | undefined;
    let footOffset = 0, footDuration = trip.access_ticks;
    if (state.stage === "access") {
      if (booking.walk) {
        if (tick !== booking.departure) footInterval = booking.walk.advance(footSlices);
        setFoot(state, footInterval?.pose ?? booking.walk.pose);
      }
      if (booking.walk ? booking.walk.done : tick - booking.departure >= trip.access_ticks) state.stage = "waiting";
    } else if (state.stage === "waiting" && booking.walk) setFoot(state, booking.walk.pose);
    if (state.stage === "waiting") {
      const here = [...this.runs.values()].filter(r => r.line === trip.line && !r.moving && !r.closed && r.index === booking.board);
      const run = here.find(r => line.spec.capacity === undefined || r.passengers.size < line.spec.capacity);
      // Full while a full vehicle stands at the stop; waiting again once it has gone.
      if (!run && here.length) state.full = true;
      else delete state.full;
      if (run) {
        booking.run = run;
        state.stage = "riding"; state.body = run.id;
        run.passengers.add(id);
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
    } else state.arrivalTick = tick + Math.max(1, Math.ceil(total - completed));
  }

  /** The walk of a rider still walking to its stop or waiting there, which it can leave the ride from. */
  footOf(id: string, state: TransitState): FootJourney | undefined {
    const booking = this.bookings.get(id);
    return booking?.walk && (state.stage === "access" || state.stage === "waiting") ? booking.walk : undefined;
  }

  /** The rider gives up its ride. */
  leave(id: string): void {
    this.bookings.delete(id);
  }

  /** Syncs observer-driven detail for every active rider walk before foot traffic steps. */
  syncDetail(): void {
    for (const booking of this.bookings.values()) booking.walk?.syncDetail();
  }

  /** Syncs timed-opening waits for every active rider walk at `tick`. */
  syncOpenings(tick: number): void {
    for (const booking of this.bookings.values()) booking.walk?.syncOpening(tick);
  }

  advance(tick: number, transit: Map<string, TransitState>,
    physicalMotion: (id: string) => number[] | undefined,
    depart: (id: string, from: string, to: string, path: ClearanceCourse, ticks: number, via?: NavigationGates,
      onward?: { to: string; path: ClearanceCourse; via: NavigationGates; ticks: number }[]) => boolean,
    skipped: (id: string) => number = () => 0,
    stalled: (id: string) => boolean = () => false,
    simTime?: number,
    park: (id: string) => void = () => {}): void {
    for (const run of this.runs.values()) {
      run.closed = !open(this.lines.get(run.line)!, simTime);
      if (!run.closed) run.parked = false;
    }
    for (const run of this.runs.values()) {
      delete run.motion;
      if (!run.moving) continue;
      const steps = physicalMotion(run.id);
      if (!steps) continue;
      run.motion = { origin: run.index, steps };
      run.fraction = steps[steps.length - 1];
      if (run.fraction < 1) continue;
      // A run that skipped unreachable stops arrives further along its line.
      const count = this.lines.get(run.line)!.spec.stops.length;
      for (let step = 0; step <= skipped(run.id); step++) {
        run.index = (run.index + 1) % count;
        if (run.index === run.lapStop) {
          if (run.visitedLapStop) run.lap++;
          run.visitedLapStop = true;
        }
      }
      run.since = tick; run.moving = false; run.fraction = 0;
    }
    for (const [id, booking] of this.bookings) this.updatePassenger(id, booking, transit.get(id)!, tick);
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
