import type { TransitState } from "./types.js";
import type { ActorObservations, AgendaEntry, AgendaObservation, HereObservation, Notice } from "./goal-types.js";

/** What holds a traveller, if anything: a crowd, a closure, a full place or a vehicle not yet come. */
const holdOf = (state: TransitState): string | undefined =>
  state.navigation === "blocked" || state.navigation === "crowded" ? state.navigation
    : state.awaitingPlace ? "awaiting_place"
      : state.awaitingEntry ? "awaiting_entry"
        : state.stage === "waiting" ? "waiting" : undefined;

export const observeHere = (actor: string, presence: Readonly<Record<string, string>>,
  transit: ReadonlyMap<string, TransitState>): HereObservation | undefined => {
  const place = presence[actor];
  if (place !== undefined) return { place };
  const state = transit.get(actor);
  if (!state) return undefined;
  const hold = holdOf(state);
  return { travelling: { from: state.from, to: state.to,
    ...(state.progress !== undefined && { progress: Math.round(state.progress * 1000) / 1000 }), ...(hold && { hold }) } };
};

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
  const held = before.travelling.hold;
  if (held === hold) return [];
  return [hold ? { kind: "here.held", sense, place: to, hold } : { kind: "here.moving", sense, place: to }];
};

/**
 * Notices are the changes between two readings of the same granted senses, and nothing
 * else: a goal added, opened or closed; leaving, arriving, a hold starting or ending.
 * Progress along the way is read, never noticed.
 */
export const deriveNotices = (before: ActorObservations, after: ActorObservations): Notice[] => [
  ...(after["sense:agenda"] ? agendaNotices(before["sense:agenda"], after["sense:agenda"]) : []),
  ...(after["sense:here"] !== undefined || before["sense:here"] !== undefined ? hereNotices(before["sense:here"], after["sense:here"]) : [])
];
