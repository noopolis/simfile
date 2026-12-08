// Trips flow groups finish, by main mode: a trip runs from one place to the next that is not a service stop
// (a stop of a line, or the end of a route ridden on one), so the walks to and from a stop and the ride
// between count once, as the service's mode. A trip by a profile
// counts as that profile; a trip on foot alone counts as a walk.

/** The trip a journey is on: the main mode it has used so far. */
export interface TripHolder { trip?: string | undefined; readonly members: readonly string[] }

export class TripTally {
  private readonly done: Record<string, number> = {};
  private readonly stops: ReadonlySet<string>;

  /** `stops` are the places where a trip changes legs rather than ends. */
  constructor(stops: ReadonlySet<string>) { this.stops = stops; }

  /** A leg starts by `mode`; the first mode other than walking is the trip's. */
  leg(journey: TripHolder, mode: string): void {
    if (journey.trip === undefined || (journey.trip === "walk" && mode !== "walk")) journey.trip = mode;
  }

  /** The journey reaches `place`: unless it changes legs there, its trip ends. */
  arrive(journey: TripHolder, place: string): void {
    if (journey.trip === undefined || this.stops.has(place)) return;
    this.done[journey.trip] = (this.done[journey.trip] ?? 0) + journey.members.length;
    journey.trip = undefined;
  }

  /** Trips finished since the last take, by main mode. */
  take(): Record<string, number> {
    const out = { ...this.done };
    for (const key of Object.keys(this.done)) delete this.done[key];
    return out;
  }
}
