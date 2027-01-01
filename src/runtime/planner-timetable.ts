import type { BodySpec, ServiceSpec } from "../schema/movement.js";

const DAY_SECONDS = 86_400;
const secondsOf = (time: string): number => Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60;
/** Laps a timetable search looks through before it gives up: hours can leave a line idle for a day. */
const MAX_LAPS = 4096;

interface LineTable {
  period: number;
  index: Map<string, number>;
  /** Ticks from the first stop to each stop: every dwell and leg before it. */
  offsets: number[];
  dwell: number[];
  /** First boarding ticks by stop, then one entry per run. */
  first: number[][];
  next: { ready: number; at: number }[];
  last: { latest: number; at: number }[];
  hours?: { from: number; to: number };
}

/** One scheduled ride: when its body stands at the boarding stop, and when it reaches the alighting stop. */
export interface TimetableRide {
  /** The tick the body reaches the boarding stop; it leaves `dwell` ticks later. */
  at: number;
  dwell: number;
  /** The tick it reaches the alighting stop. */
  arrive: number;
}

/**
 * The declared timetable a planner knows: each body on a line reaches its next stop after the
 * stop's `dwell_ticks` and `travel_ticks`, from its start stop at tick 0, and no rider boards
 * outside the line's hours. It never knows where a body really is.
 */
export class Timetable {
  private readonly lines = new Map<string, LineTable>();

  constructor(services: Readonly<Record<string, ServiceSpec>>, bodies: Readonly<Record<string, BodySpec>>, private readonly secondsPerTick: number) {
    for (const [id, spec] of Object.entries(services)) {
      const offsets: number[] = [];
      let period = 0;
      for (const stop of spec.stops) {
        offsets.push(period);
        period += stop.dwell_ticks + stop.travel_ticks;
      }
      const index = new Map(spec.stops.map((stop, i) => [stop.id, i]));
      const starts = Object.keys(bodies).sort().flatMap((body) => bodies[body]!.service?.line === id ? [offsets[index.get(bodies[body]!.service!.start)!]!] : []);
      const first = offsets.map(stop => starts.map(start => ((stop - start) % period + period) % period));
      this.lines.set(id, { period, index, offsets, dwell: spec.stops.map((stop) => stop.dwell_ticks), first, next: [], last: [],
        ...(spec.hours && { hours: { from: secondsOf(spec.hours.from), to: secondsOf(spec.hours.to) } }) });
    }
  }

  private open(line: LineTable, tick: number): boolean {
    if (!line.hours) return true;
    const t = ((tick * this.secondsPerTick) % DAY_SECONDS + DAY_SECONDS) % DAY_SECONDS, { from, to } = line.hours;
    return from < to ? t >= from && t < to : t >= from || t < to;
  }

  /** Ticks from one stop to a later one along the line, dwells included; a full lap to itself. */
  private span(line: LineTable, from: number, to: number): number {
    const distance = line.offsets[to]! - line.offsets[from]!;
    return distance > 0 ? distance : distance + line.period;
  }

  /** The first ride a rider at `board` from tick `ready` can take to `alight`. */
  next(lineId: string, board: string, alight: string, ready: number): TimetableRide | undefined {
    const line = this.lines.get(lineId);
    const b = line?.index.get(board), a = line?.index.get(alight);
    if (!line || b === undefined || a === undefined || b === a) return undefined;
    // Riders at the same stop share the earliest open departure until it
    // leaves. Only the time spent aboard depends on the destination.
    const cached = line.next[b], dwell = line.dwell[b]!;
    if (cached && cached.ready <= ready && ready <= cached.at + dwell)
      return { at: cached.at, dwell, arrive: cached.at + this.span(line, b, a) };
    let best: TimetableRide | undefined;
    for (const offset of line.first[b]!) {
      for (let lap = Math.max(0, Math.ceil((ready - line.dwell[b]! - offset) / line.period)), tries = 0; tries < MAX_LAPS; lap += 1, tries += 1) {
        const at = offset + lap * line.period;
        if (!this.open(line, at)) continue;
        if (!best || at < best.at) best = { at, dwell: line.dwell[b]!, arrive: at + this.span(line, b, a) };
        break;
      }
    }
    if (best) line.next[b] = { ready, at: best.at };
    return best;
  }

  /** The last ride from `board` that reaches `alight` by tick `by`. */
  last(lineId: string, board: string, alight: string, by: number): TimetableRide | undefined {
    const line = this.lines.get(lineId);
    const b = line?.index.get(board), a = line?.index.get(alight);
    if (!line || b === undefined || a === undefined || b === a) return undefined;
    const span = this.span(line, b, a);
    const cached = line.last[b], latest = by - span;
    if (cached && cached.latest >= latest && latest >= cached.at)
      return { at: cached.at, dwell: line.dwell[b]!, arrive: cached.at + span };
    let best: TimetableRide | undefined;
    for (const offset of line.first[b]!) {
      for (let lap = Math.floor((latest - offset) / line.period), tries = 0; lap >= 0 && tries < MAX_LAPS; lap -= 1, tries += 1) {
        const at = offset + lap * line.period;
        if (!this.open(line, at)) continue;
        if (!best || at > best.at) best = { at, dwell: line.dwell[b]!, arrive: at + span };
        break;
      }
    }
    if (best) line.last[b] = { latest, at: best.at };
    return best;
  }
}
