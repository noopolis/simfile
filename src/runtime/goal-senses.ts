import { INSTRUMENT_SENSE_PREFIX, type ActorSense } from "../schema/goals.js";
import type { ActorAgenda } from "./goal-agenda.js";
import type { RoutePlanner } from "./route-planner.js";
import type { TransitState } from "./types.js";
import type { ActorObservations, AgendaEntry, AgendaObservation, HereObservation, Notice } from "./goal-types.js";

/** What holds a traveller, if anything: a crowd, a closure, a full place or a vehicle not yet come. */
export const holdOf = (state: TransitState): string | undefined =>
  state.navigation === "blocked" || state.navigation === "crowded" || state.navigation === "waiting" || state.navigation === "full" ? state.navigation
    : state.awaitingPlace ? "awaiting_place"
      : state.awaitingEntry ? "awaiting_entry"
        : state.stage === "waiting" ? state.full ? "full" : "waiting" : undefined;

export const observeHere = (actor: string, presence: Readonly<Record<string, string>>,
  transit: ReadonlyMap<string, TransitState>): HereObservation | undefined => {
  const place = presence[actor];
  if (place !== undefined) return { place };
  const state = transit.get(actor);
  if (!state) return undefined;
  const hold = holdOf(state);
  const passed = state.through?.filter((mark) => (state.progress ?? 0) >= mark.progress - 1e-9).map((mark) => mark.place);
  return { travelling: { from: state.from, to: state.to,
    ...(state.progress !== undefined && { progress: Math.round(state.progress * 1000) / 1000 }), ...(hold && { hold }), ...(passed && { passed }) } };
};

/** A mechanical traveller needs a fresh reading when a granted sense can
 * produce a notice. Along an ordinary trip, progress alone never does. */
export function travelNoticesUnchanged(
  state: TransitState,
  granted: readonly ActorSense[],
  previous: ActorObservations,
  agenda: ActorAgenda,
  planners: ReadonlyMap<string, RoutePlanner>
): boolean {
  for (const sense of granted) {
    if (sense === "sense:here") {
      const here = previous[sense];
      if (!here || !("travelling" in here) || state.through || here.travelling.hold !== holdOf(state)
        || here.travelling.from !== state.from || here.travelling.to !== state.to) return false;
    } else if (sense === "sense:agenda") {
      if (previous[sense] !== agenda.observe()) return false;
    } else if (previous[sense] !== planners.get(sense.slice(INSTRUMENT_SENSE_PREFIX.length))?.currentView()) return false;
  }
  return true;
}

const entryKey = (entry: AgendaEntry): string => `${entry.goal}:${entry.day}`;

const agendaNotices = (before: AgendaObservation | undefined, after: AgendaObservation): Notice[] => {
  const previous = new Map((before?.goals ?? []).map((entry) => [entryKey(entry), entry]));
  const notices: Notice[] = [];
  for (const entry of after.goals) {
    const was = previous.get(entryKey(entry));
    const about = { sense: "sense:agenda" as const, goal: entry.goal, day: entry.day, place: entry.at };
    if (!was) notices.push({ kind: "goal.added", ...about });
    if ((was?.state ?? "upcoming") !== entry.state)
      notices.push({ kind: entry.state === "open" ? "goal.opened" : `goal.${entry.state as "met" | "late" | "missed"}`, ...about });
  }
  return notices;
};

const hereNotices = (before: HereObservation | undefined, after: HereObservation | undefined): Notice[] => {
  if (!after) return [];
  const sense = "sense:here" as const;
  if ("place" in after) {
    return before && "travelling" in before ? [{ kind: "here.arrived", sense, place: after.place }] : [];
  }
  const { to, hold } = after.travelling;
  if (!before || "place" in before) return [{ kind: "here.left", sense, place: to }, ...(hold ? [{ kind: "here.held" as const, sense, place: to, hold }] : [])];
  const passed = (after.travelling.passed ?? []).slice(before.travelling.to === to ? (before.travelling.passed ?? []).length : 0)
    .map((place): Notice => ({ kind: "here.passed", sense, place }));
  const held = before.travelling.hold;
  if (held === hold) return passed;
  return [...passed, hold ? { kind: "here.held", sense, place: to, hold } : { kind: "here.moving", sense, place: to }];
};

/**
 * Notices are the changes between two readings of the same granted senses, and nothing
 * else: a goal added, opened or closed; leaving, arriving, a hold starting or ending.
 * Progress along the way is read, never noticed.
 */
export const deriveNotices = (before: ActorObservations, after: ActorObservations): Notice[] => [
  ...(after["sense:agenda"] && after["sense:agenda"] !== before["sense:agenda"] ? agendaNotices(before["sense:agenda"], after["sense:agenda"]) : []),
  ...(after["sense:here"] !== undefined || before["sense:here"] !== undefined ? hereNotices(before["sense:here"], after["sense:here"]) : []),
  ...instrumentNotices(before, after)
];

/** A planner's new snapshot, in the order the senses are named. */
const instrumentNotices = (before: ActorObservations, after: ActorObservations): Notice[] =>
  (Object.keys(after).filter((sense) => sense.startsWith("sense:instrument/")).sort() as `sense:instrument/${string}`[]).flatMap((sense) => {
    const now = after[sense], was = before[sense];
    return now && now.snapshot !== was?.snapshot ? [{ kind: "instrument.published" as const, sense, snapshot: now.snapshot }] : [];
  });

/**
 * An agent's notices, numbered from 1. Reading never removes them: each reader keeps its own
 * cursor. Only the last `limit` are kept; a reader whose cursor falls behind them is told how
 * many it lost.
 */
export class NoticeLog {
  private readonly kept: Notice[] = [];
  private first = 1;

  constructor(private readonly limit: number) {}

  push(notices: readonly Notice[]): void {
    this.kept.push(...notices);
    const over = this.kept.length - this.limit;
    if (over > 0) {
      this.kept.splice(0, over);
      this.first += over;
    }
  }

  read(since = 0): { notices: Notice[]; cursor: number; lost?: number } {
    const from = Math.max(since + 1, this.first);
    const lost = this.first - (since + 1);
    return {
      notices: this.kept.slice(from - this.first).map((notice) => ({ ...notice })),
      cursor: this.first + this.kept.length - 1,
      ...(lost > 0 && { lost })
    };
  }
}
