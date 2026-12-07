import { poseOnCourse } from "../kernel/course.js";
import type { RideSpec, ServiceSpec } from "../schema/movement.js";
import { FootJourney, footSlices, setFoot } from "./foot-journey.js";
import { effectiveStopAt, refreshNavigation } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

/** One rider waiting at a service stop in strict FIFO order. */
export interface ServiceWaitEntry {
  readonly actorId: string;
  readonly enteredTick: number;
  readonly order: number;
}

/** Explicit FIFO stop wait queues (`(enteredTick, order, actorId)`) kept across coarse spans. */
export class StopWaitQueues {
  private readonly byStop = new Map<string, ServiceWaitEntry[]>();
  private readonly actorStop = new Map<string, string>();
  private nextOrder = 0;

  private key(line: string, stopIndex: number): string { return `${line}/${stopIndex}`; }

  enqueue(line: string, stopIndex: number, actorId: string, tick: number): void {
    const k = this.key(line, stopIndex);
    const existing = this.actorStop.get(actorId);
    if (existing === k) return;
    if (existing !== undefined) this.remove(actorId);
    this.actorStop.set(actorId, k);
    let queue = this.byStop.get(k);
    if (!queue) { queue = []; this.byStop.set(k, queue); }
    queue.push({ actorId, enteredTick: tick, order: this.nextOrder++ });
  }

  remove(actorId: string): void {
    const k = this.actorStop.get(actorId);
    if (k === undefined) return;
    this.actorStop.delete(actorId);
    const queue = this.byStop.get(k);
    if (!queue) return;
    const idx = queue.findIndex((entry) => entry.actorId === actorId);
    if (idx >= 0) queue.splice(idx, 1);
    if (queue.length === 0) this.byStop.delete(k);
  }

  queueOf(line: string, stopIndex: number): readonly ServiceWaitEntry[] {
    return this.byStop.get(this.key(line, stopIndex)) ?? [];
  }

  /** All non-empty queues in deterministic stop-key order. */
  allQueues(): [string, readonly ServiceWaitEntry[]][] {
    return [...this.byStop.entries()]
      .filter(([, q]) => q.length > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Removes any queued actor that is no longer actively waiting. */
  prune(isWaiting: (actorId: string) => boolean): void {
    for (const actorId of [...this.actorStop.keys()]) {
      if (!isWaiting(actorId)) this.remove(actorId);
    }
  }

  clear(): void {
    this.byStop.clear();
    this.actorStop.clear();
  }
}

export interface CoarseServiceLineView {
  spec: ServiceSpec;
  offsets: number[];
  duration: number;
}

export interface CoarseServiceRunView {
  id: string;
  line: string;
  index: number;
  moving: boolean;
  fraction: number;
  passengers: Set<string>;
  closed?: boolean;
}

export interface CoarseServiceBookingView {
  binding: RideSpec;
  board: number;
  alight: number;
  duration: number;
  departure: number;
  exit?: number;
  reverse: boolean;
  walk?: FootJourney;
  run?: CoarseServiceRunView;
}

export interface CoarseServiceAdvanceRun extends CoarseServiceRunView {
  lapStop: number;
  visitedLapStop: boolean;
  lap: number;
  since: number;
  motion?: unknown;
  parked?: boolean;
}

const advanceCoarseFootLeg = (walk: FootJourney, navigation: NavigationWorld | undefined, tick: number): void => {
  const t = walk.trip;
  if (navigation && t.navigation && t.navigation.version !== navigation.version) {
    refreshNavigation(t, navigation, poseOnCourse(t.path, t.progressSteps / Math.max(1, t.totalSteps)));
  }
  if (navigation?.hasOpenings && t.navigation) {
    t.waitingStopAt = navigation.openingStopStep(t.navigation.via, t.progressSteps, t.totalSteps, tick, walk.profile?.classes);
  } else {
    delete t.waitingStopAt;
  }
  const limit = effectiveStopAt(t) ?? t.totalSteps;
  t.progressSteps = Math.min(limit, t.progressSteps + footSlices);
};

/** Updates one passenger booking in `coarse` mode without FootTraffic, enforcing FIFO wait queues. */
export const updateCoarseServicePassenger = (
  id: string,
  booking: CoarseServiceBookingView,
  state: TransitState,
  line: CoarseServiceLineView,
  runs: ReadonlyMap<string, CoarseServiceRunView>,
  bookings: Map<string, CoarseServiceBookingView>,
  waitQueues: StopWaitQueues,
  navigation: NavigationWorld | undefined,
  tick: number,
  transit: ReadonlyMap<string, TransitState>,
  travelTime: (line: CoarseServiceLineView, from: number, to: number) => number,
  selectBoard: (id: string, booking: CoarseServiceBookingView, here: CoarseServiceRunView[], capacity: number | undefined, tick: number, transit: ReadonlyMap<string, TransitState>) => { run?: CoarseServiceRunView; waitCompanion?: boolean },
  pushTransition: (kind: "service.boarded" | "service.alighted", agent: string, service: string, body: string, stop: string, causes?: readonly string[]) => void,
  allowBoarding: boolean,
  causes?: readonly string[]
): void => {
  const trip = booking.binding;
  delete state.exitBody;
  setFoot(state);
  delete state.motion;
  state.corridor = trip.line;

  if (state.stage === "access") {
    if (booking.walk && tick !== booking.departure) advanceCoarseFootLeg(booking.walk, navigation, tick);
    if (booking.walk ? booking.walk.done : tick - booking.departure >= trip.access_ticks) {
      state.stage = "waiting";
      waitQueues.enqueue(trip.line, booking.board, id, tick);
    }
  }

  if (state.stage === "waiting" && allowBoarding) {
    waitQueues.enqueue(trip.line, booking.board, id, tick);
    const here = [...runs.values()].filter((r) => r.line === trip.line && !r.moving && !r.closed && r.index === booking.board);
    const { run, waitCompanion } = selectBoard(id, booking, here, line.spec.capacity, tick, transit);
    if (!run && here.length && !waitCompanion) state.full = true;
    else delete state.full;
    if (run) {
      booking.run = run;
      state.stage = "riding";
      state.body = run.id;
      run.passengers.add(id);
      waitQueues.remove(id);
      pushTransition("service.boarded", id, trip.line, run.id, trip.board, causes);
      booking.walk?.release();
      delete booking.walk;
    }
  }

  if (state.stage === "riding" && !booking.run!.moving && booking.run!.index === booking.alight) {
    const run = booking.run!;
    if (trip.exit && !booking.walk) {
      booking.walk = new FootJourney(navigation!, trip.exit, booking.reverse, trip.exit_ticks, id, "rest");
      booking.exit = tick;
    }
    pushTransition("service.alighted", id, trip.line, run.id, trip.alight);
    run.passengers.delete(id);
    delete state.body;
    state.stage = "egress";
    booking.exit ??= tick;
  }

  let completed = 0;
  if (state.stage === "access") {
    completed = booking.walk ? booking.walk.progress * trip.access_ticks : tick - booking.departure;
    state.stageProgress = trip.access_ticks ? completed / trip.access_ticks : 1;
  } else if (state.stage === "waiting") {
    completed = trip.access_ticks;
    state.stageProgress = 0;
  } else if (state.stage === "riding") {
    const run = booking.run!;
    const travelled = travelTime(line, booking.board, run.index) + run.fraction * line.spec.stops[run.index]!.travel_ticks;
    state.stageProgress = booking.duration ? travelled / booking.duration : 1;
    completed = trip.access_ticks + travelled;
  } else {
    if (booking.walk && tick !== booking.exit) advanceCoarseFootLeg(booking.walk, navigation, tick);
    const elapsed = booking.walk ? booking.walk.progress * trip.exit_ticks : Math.min(trip.exit_ticks, tick - booking.exit!);
    state.stageProgress = trip.exit_ticks ? elapsed / trip.exit_ticks : 1;
    completed = trip.access_ticks + booking.duration + elapsed;
  }

  const total = trip.access_ticks + booking.duration + trip.exit_ticks;
  state.progress = total ? completed / total : 1;
  if (state.stage === "egress" && state.stageProgress >= 1) {
    state.arrivalTick = tick;
    bookings.delete(id);
  } else {
    state.arrivalTick = tick + Math.max(1, Math.ceil(total - completed));
  }
};

/** Runs passenger access, alighting/egress, and strict FIFO stop-queue boarding for both full and coarse modes. */
export const stepServicePassengers = <B extends { binding: { line: string }; board: number }, C>(
  bookings: ReadonlyMap<string, B>,
  waitQueues: StopWaitQueues,
  transit: ReadonlyMap<string, TransitState>,
  stepAccess: (id: string, booking: B, state: TransitState) => C,
  stepOther: (id: string, booking: B, state: TransitState, allowBoarding: boolean, carried?: C) => void
): void => {
  const handled = new Set<string>();
  const carried = new Map<string, C>();
  for (const [id, booking] of bookings) {
    const state = transit.get(id);
    if (!state || state.stage !== "access") continue;
    const carry = stepAccess(id, booking, state);
    if ((state as TransitState).stage === "waiting") carried.set(id, carry);
    else handled.add(id);
  }
  for (const [id, booking] of [...bookings]) {
    if (handled.has(id)) continue;
    const state = transit.get(id);
    if (!state) continue;
    if (state.stage === "waiting") {
      const queue = waitQueues.queueOf(booking.binding.line, booking.board);
      for (const entry of [...queue]) {
        if (handled.has(entry.actorId)) continue;
        const b = bookings.get(entry.actorId);
        const st = transit.get(entry.actorId);
        if (!b || !st || st.stage !== "waiting") {
          waitQueues.remove(entry.actorId);
          continue;
        }
        handled.add(entry.actorId);
        stepOther(entry.actorId, b, st, true, carried.get(entry.actorId));
      }
      if (!handled.has(id)) {
        handled.add(id);
        stepOther(id, booking, state, true, carried.get(id));
      }
      continue;
    }
    handled.add(id);
    stepOther(id, booking, state, false);
  }
};

/** Advances service run open/closed state and stop arrivals for both full and coarse modes. */
export const advanceServiceRuns = (
  runs: ReadonlyMap<string, CoarseServiceAdvanceRun>,
  lines: ReadonlyMap<string, CoarseServiceLineView>,
  tick: number,
  isOpen: (line: CoarseServiceLineView) => boolean,
  stepRun: (run: CoarseServiceAdvanceRun) => number | undefined,
  skipped: (id: string) => number
): void => {
  for (const run of runs.values()) {
    run.closed = !isOpen(lines.get(run.line)!);
    if (!run.closed) run.parked = false;
  }
  for (const run of runs.values()) {
    delete run.motion;
    if (!run.moving) continue;
    const frac = stepRun(run);
    if (frac === undefined) continue;
    run.fraction = frac;
    if (run.fraction < 1) continue;
    const count = lines.get(run.line)!.spec.stops.length;
    for (let step = 0; step <= skipped(run.id); step++) {
      run.index = (run.index + 1) % count;
      if (run.index === run.lapStop) {
        if (run.visitedLapStop) run.lap++;
        run.visitedLapStop = true;
      }
    }
    run.since = tick;
    run.moving = false;
    run.fraction = 0;
  }
};

/** Advances scheduled service runs and FIFO passenger boarding in `coarse` fidelity. */
export const advanceCoarseServiceRuns = (
  runs: ReadonlyMap<string, CoarseServiceAdvanceRun>,
  lines: ReadonlyMap<string, CoarseServiceLineView>,
  bookings: ReadonlyMap<string, CoarseServiceBookingView>,
  waitQueues: StopWaitQueues,
  transit: ReadonlyMap<string, TransitState>,
  tick: number,
  isOpen: (line: CoarseServiceLineView) => boolean,
  bodyProgress: (id: string) => number | undefined,
  skipped: (id: string) => number,
  clearGroupBoardings: () => void,
  updateOne: (id: string, booking: CoarseServiceBookingView, state: TransitState, allowBoarding: boolean) => void
): void => {
  advanceServiceRuns(runs, lines, tick, isOpen, (run) => bodyProgress(run.id), skipped);
  clearGroupBoardings();
  stepServicePassengers(
    bookings,
    waitQueues,
    transit,
    (id, booking, state) => updateOne(id, booking, state, false),
    (id, booking, state, allow) => updateOne(id, booking, state, allow)
  );
};
