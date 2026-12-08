import { DEFAULT_EMITTER_STREAM_ID } from "../ledger/stable.js";
import { MEMBER_EVENT_KINDS, type EventAtom } from "../schema/event-atoms.js";
import { parseMemberId } from "../schema/cohorts.js";
import type { CohortMembers } from "./cohort-members.js";
import type { TransitState } from "./types.js";

/** Where one event goes: its stream, its seq there, and the `world` seq after it. */
export interface LedgerSlot {
  stream: string;
  seq: number;
  next: number;
}

/** The stream of a cohort's crowd trips. */
export const cohortStream = (cohort: string): string => `cohort:${cohort}`;

const SERVICE_OR_LOOKUP = new Set(["service.boarded", "service.alighted", "instrument.answered"]);
const GOAL_KINDS = new Set(["goal.met", "goal.late", "goal.missed"]);

/**
 * Assigns every event of a run to one emitter stream, each numbered from 1. Anything that is not
 * a crowd member's travel goes to `world`, as do recorded trips; every other crowd trip goes to
 * its cohort's stream. A trip's stream is chosen when it sets out and holds for all its events, so
 * the assignment, and with it the `world` stream, is the same whatever is later persisted.
 *
 * A crowd trip is recorded when, at its departure, it rides a vehicle (which others share: its
 * capacity and stops), it walks where named individuals' bodies can meet it (`foot_spacing` in a
 * world where a named individual moves), its origin or destination is a place where a named
 * individual is or is travelling to or from, or any of its events (its goal outcomes at any
 * place its goals can name included) could match an `event:` atom a rule, generator or probe
 * reacts to. A member's goal outcome with no trip under way is judged on its own place.
 */

/** What a crowd trip does, as it sets out. */
export interface CrowdTrip {
  /** Its origin and destination. */
  ends: readonly string[];
  /** Its waypoints. */
  passed?: readonly string[];
  /** Every place the member's goals can name, where a goal outcome during the trip may fall. */
  goals?: readonly string[];
  /** It rides a scheduled vehicle. */
  rides?: boolean;
  /** It walks on the network (a walk, or a ride's access and exit). */
  walks?: boolean;
  /** It drives a private vehicle. Those trips are recorded, same as shared rides. */
  drives?: boolean;
}
export class TripStreams {
  private readonly counts = new Map<string, number>();
  private readonly trips = new Map<string, { stream: string; until?: number }>();
  private readonly atoms: readonly EventAtom[];
  /** The tick being stepped: a trip's events end with the tick it arrives in. */
  tick = 0;

  /**
   * `contact`: named individuals' bodies can meet every walking member (`foot_detail: full` with
   * `foot_spacing`, and a named individual who moves), so every walk is recorded.
   * `observedTrip`: under observer-driven adaptive detail, only walks that enter an observer zone
   * can meet an observer.
   */
  constructor(private readonly members: CohortMembers, atoms: readonly EventAtom[], private readonly named: readonly string[],
    private readonly presence: Readonly<Record<string, string>>, private readonly transit: ReadonlyMap<string, TransitState>,
    private readonly contact = false, private readonly observedTrip?: (member: string, trip: CrowdTrip) => boolean) {
    this.atoms = atoms.filter((atom) => MEMBER_EVENT_KINDS.has(atom.event) && (atom.actor === undefined || this.members.cohortOf(atom.actor) !== undefined));
  }

  /**
   * Whether a member's events are recorded in `world`: a named individual is at one of `ends` or
   * travels to or from one, or an atom could match its events at `ends` or `passed`.
   */
  private recorded(member: string, ends: readonly string[], passed: readonly string[] = [], kinds?: ReadonlySet<string>): boolean {
    const near = new Set(ends);
    for (const id of this.named) {
      const at = this.presence[id];
      if (at !== undefined ? near.has(at) : this.travelsNear(id, near)) return true;
    }
    for (const place of passed) near.add(place);
    return this.atoms.some((atom) => (!kinds || kinds.has(atom.event)) && (atom.actor === undefined || atom.actor === member)
      && (SERVICE_OR_LOOKUP.has(atom.event) || ((atom.target === undefined || near.has(atom.target)) && (atom.scope === undefined || near.has(atom.scope)))));
  }

  private travelsNear(id: string, near: ReadonlySet<string>): boolean {
    const state = this.transit.get(id);
    return !!state && (near.has(state.from) || near.has(state.to));
  }

  private crowd(member: string): string {
    return cohortStream(parseMemberId(member)!.cohort);
  }

  /**
   * A member sets out: its trip's stream is chosen now. Returns the undo for a departure that
   * did not start, which also returns any seq the trip took meanwhile.
   */
  startTrip(member: string, trip: CrowdTrip): () => void {
    const before = this.trips.get(member);
    const shared = trip.rides || (trip.walks && (this.contact || !!this.observedTrip?.(member, trip)));
    const stream = shared || trip.drives || this.recorded(member, trip.ends, [...trip.passed ?? [], ...trip.goals ?? []]) ? DEFAULT_EMITTER_STREAM_ID : this.crowd(member);
    const count = this.counts.get(stream);
    this.trips.set(member, { stream });
    return () => {
      if (before) this.trips.set(member, before);
      else this.trips.delete(member);
      if (count === undefined) this.counts.delete(stream);
      else this.counts.set(stream, count);
    };
  }

  /** The stream of the trip a member is on (or arrived from this tick), if any. */
  tripStream(member: string): string | undefined {
    const trip = this.trips.get(member);
    return trip && (trip.until === undefined || trip.until === this.tick) ? trip.stream : undefined;
  }

  /** The slot of one event: `place` judges a member's event that belongs to no trip. */
  slot(actor: string, kind: string, worldSeq: number, place?: string): LedgerSlot {
    const stream = this.members.cohortOf(actor) === undefined ? DEFAULT_EMITTER_STREAM_ID : this.memberStream(actor, kind, place);
    if (stream === DEFAULT_EMITTER_STREAM_ID) return { stream, seq: worldSeq, next: worldSeq + 1 };
    const seq = (this.counts.get(stream) ?? 0) + 1;
    this.counts.set(stream, seq);
    return { stream, seq, next: worldSeq };
  }

  private memberStream(member: string, kind: string, place?: string): string {
    // Parking and reclaim are fleet facts. They stay on `world` even during a crowd trip.
    if (kind === "profile.switched" || SERVICE_OR_LOOKUP.has(kind)) return DEFAULT_EMITTER_STREAM_ID;
    const stream = this.tripStream(member);
    if (stream !== undefined) {
      if (kind === "presence.arrived") this.trips.get(member)!.until = this.tick;
      return stream;
    }
    return this.recorded(member, place === undefined ? [] : [place], [], GOAL_KINDS) ? DEFAULT_EMITTER_STREAM_ID : this.crowd(member);
  }

  /** Every non-`world` stream with the last seq it holds, in stream order. */
  finals(): { stream: string; seq: number }[] {
    return [...this.counts].map(([stream, seq]) => ({ stream, seq })).sort((a, b) => a.stream < b.stream ? -1 : a.stream > b.stream ? 1 : 0);
  }
}

/** The slot of an event in a run without crowd streams: always the next `world` seq. */
export const ledgerSlot = (streams: TripStreams | undefined, actor: string, kind: string, seq: number, place?: string): LedgerSlot =>
  streams ? streams.slot(actor, kind, seq, place) : { stream: DEFAULT_EMITTER_STREAM_ID, seq, next: seq + 1 };
