// Gathers cohort members into travelling groups. Members who hold the same places for the day and
// leave within the same few minutes travel as one count, led by one of them. Cohorts that would use
// a private vehicle stay per person.

import { memberId } from "../schema/cohorts.js";
import type { Simfile } from "../schema/model.js";
import type { CohortMembers } from "./cohort-members.js";
import type { CompiledGoal } from "./goal-time.js";

/** Members leaving this close together travel as one group. */
const BUCKET_SECONDS = 600;
const SHARE_SLICE = 25, MAX_SLICES = 16, SHARE_GIVE_UP = 3600;

export interface FlowGroupSpec {
  id: string;
  /** The member whose agenda, margins, walking speed and planner profile the group travels by. */
  leader: string;
  members: string[];
  start: string;
  /** Written goals in place of the leader's own: a shared trip out and back. */
  goals?: CompiledGoal[];
}

/** Whether a cohort travels as groups: a goal seeker that would not take a private vehicle. */
export const travelsAsGroups = (simfile: Pick<Simfile, "cohorts" | "policies" | "services">, cohortId: string | undefined): boolean => {
  const policy = simfile.policies?.[simfile.cohorts?.[cohortId ?? ""]?.policy ?? ""];
  if (policy?.kind !== "goal_seeker") return false;
  const services = new Set(Object.values(simfile.services ?? {}).map((service) => service.mode));
  return !Object.entries(policy.modes ?? {}).some(([mode, weight]) => weight > 0 && mode !== "walk" && !services.has(mode));
};

/** The members who travel one by one: all of them, or with flow groups only those who would take a private vehicle. */
export const perPersonMembers = (simfile: Simfile, members: CohortMembers): Iterable<string> =>
  simfile.navigation?.flow_groups === true ? [...members.ids()].filter((id) => !travelsAsGroups(simfile, members.cohortOf(id))) : members.ids();

const push = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** Every travelling group of every cohort that travels as groups, in cohort and member order. */
export const flowGroups = (simfile: Simfile, members: CohortMembers): FlowGroupSpec[] => {
  const out: FlowGroupSpec[] = [];
  const clockStart = Math.round(simfile.variables.local_minute?.initial ?? 0);
  const shares = [...DAY_TRIPS, ...nightTrips((simfile.name ?? "").toLowerCase())];
  for (const cohort of members.cohortIds) {
    if (!travelsAsGroups(simfile, cohort)) continue;
    const goals = members.goals(cohort);
    const groups = new Map<string, { at: number; id: string; start: string }[]>();
    const pairs = new Map<string, string[]>();
    for (let index = 0; index < members.cohort(cohort)!.count; index += 1) {
      const setup = members.setup(memberId(cohort, index))!;
      const held = goals.map((goal) => members.goalOn(setup, goal.index, 0));
      const timed = held.find((goal) => goal.by !== undefined) ?? held.find((goal, i) => i > 0 && goal.notBefore !== undefined);
      const at = timed?.by ?? timed?.notBefore ?? 0;
      push(groups, `${setup.start}|${held.map((goal) => goal.at).join("|")}|${Math.floor(at / BUCKET_SECONDS)}`, { at, id: setup.id, start: setup.start });
      const away = held.find((goal) => goal.at !== setup.start)?.at;
      if (away) push(pairs, `${setup.start}\u0000${away}`, setup.id);
    }
    let n = 0;
    for (const list of groups.values()) {
      list.sort((a, b) => a.at - b.at);
      out.push({ id: `${cohort}~${n++}`, leader: list[Math.floor((list.length - 1) / 2)]!.id, members: list.map((entry) => entry.id), start: list[0]!.start });
    }
    for (const [pair, list] of pairs) {
      const [home, away] = pair.split("\u0000") as [string, string];
      shares.forEach((trip, t) => {
        const count = Math.round(list.length * trip.share);
        if (count <= 0) return;
        const slices = Math.min(MAX_SLICES, Math.max(1, Math.ceil(count / SHARE_SLICE)));
        const offset = (t * 7919) % list.length;
        const chosen = Array.from({ length: count }, (_, i) => list[(offset + i) % list.length]!);
        const [from, to] = trip.reverse ? [away, home] : [home, away];
        const mid = ((trip.mid - clockStart) % 1440 + 1440) % 1440;
        for (let slice = 0; slice < slices; slice += 1) {
          const group = chosen.slice(Math.floor(slice * count / slices), Math.floor((slice + 1) * count / slices));
          if (group.length === 0) continue;
          const arrive = mid + ((slice + 0.5) / slices - 0.5) * 2 * trip.spread;
          out.push({
            id: `${cohort}~${n++}.${trip.id}`, leader: group[0]!, members: group, start: from,
            goals: [
              { index: 0, at: to, by: Math.round(arrive * 60) % 86400, late: 600, giveUp: SHARE_GIVE_UP, stay: trip.stay * 60 },
              { index: 1, at: from, late: 0, giveUp: SHARE_GIVE_UP, stay: 0 }
            ]
          });
        }
      });
    }
  }
  return out;
};

interface ShareTrip { id: string; share: number; mid: number; spread: number; stay: number; reverse?: boolean }

// Shares of each pair of places that go out at midday and in the evening: lunch and the school
// pickup start from work, a short shop and an evening out from home.
const DAY_TRIPS: readonly ShareTrip[] = [
  { id: "lunch", share: 0.22, mid: 12 * 60 + 10, spread: 55, stay: 25, reverse: true },
  { id: "shop", share: 0.12, mid: 12 * 60 + 40, spread: 50, stay: 25 },
  { id: "pickup", share: 0.1, mid: 15 * 60 + 20, spread: 35, stay: 25, reverse: true },
  { id: "evening", share: 0.28, mid: 18 * 60 + 50, spread: 70, stay: 25 }
];

// Shares that are out during the night. Windows are wall-clock minutes. Sized from each city's late
// service: Amsterdam night buses, Berlin clubs, Paris Noctilien, Tokyo's last and first trains,
// Florence's quiet nights, Pompeii's taverns and bakers.
const NIGHT: Record<string, readonly ShareTrip[]> = {
  amsterdam: [
    { id: "late-evening", share: 0.12, mid: 21 * 60 + 20, spread: 40, stay: 40 },
    { id: "nightlife", share: 0.14, mid: 23 * 60 + 20, spread: 70, stay: 60 },
    { id: "night-bus", share: 0.08, mid: 1 * 60 + 10, spread: 50, stay: 25 },
    { id: "late-night", share: 0.05, mid: 2 * 60 + 40, spread: 40, stay: 30 },
    { id: "late-shift", share: 0.04, mid: 21 * 60 + 50, spread: 25, stay: 420 },
    { id: "early", share: 0.07, mid: 5 * 60 + 5, spread: 35, stay: 20 },
  ],
  berlin: [
    { id: "nightlife", share: 0.16, mid: 22 * 60 + 30, spread: 70, stay: 80 },
    { id: "clubs", share: 0.12, mid: 1 * 60 + 10, spread: 80, stay: 90 },
    { id: "night-bus", share: 0.07, mid: 3 * 60, spread: 40, stay: 25 },
    { id: "late-shift", share: 0.04, mid: 22 * 60, spread: 25, stay: 420 },
    { id: "early", share: 0.06, mid: 5 * 60, spread: 30, stay: 20 },
  ],
  paris: [
    { id: "nightlife", share: 0.13, mid: 22 * 60 + 20, spread: 55, stay: 55 },
    { id: "noctilien", share: 0.1, mid: 0 * 60 + 50, spread: 55, stay: 30 },
    { id: "late-night", share: 0.05, mid: 2 * 60 + 40, spread: 35, stay: 30 },
    { id: "late-shift", share: 0.04, mid: 21 * 60 + 40, spread: 25, stay: 430 },
    { id: "bakers", share: 0.07, mid: 4 * 60 + 40, spread: 30, stay: 20 },
  ],
  tokyo: [
    { id: "last-train", share: 0.2, mid: 23 * 60 + 35, spread: 30, stay: 12 },
    { id: "after-last", share: 0.05, mid: 1 * 60, spread: 30, stay: 25 },
    { id: "night-bus", share: 0.04, mid: 2 * 60 + 30, spread: 30, stay: 25 },
    { id: "late-shift", share: 0.05, mid: 22 * 60, spread: 20, stay: 400 },
    { id: "first-train", share: 0.1, mid: 5 * 60, spread: 25, stay: 15 },
  ],
  florence: [
    { id: "passeggiata", share: 0.09, mid: 21 * 60 + 15, spread: 35, stay: 40 },
    { id: "late", share: 0.05, mid: 23 * 60 + 10, spread: 35, stay: 45 },
    { id: "night", share: 0.03, mid: 1 * 60 + 40, spread: 40, stay: 35 },
    { id: "market", share: 0.06, mid: 4 * 60 + 45, spread: 30, stay: 20 },
  ],
  pompeii: [
    { id: "taverns", share: 0.1, mid: 21 * 60, spread: 40, stay: 50 },
    { id: "watch", share: 0.04, mid: 0 * 60 + 40, spread: 50, stay: 30 },
    { id: "bakers", share: 0.08, mid: 4 * 60 + 15, spread: 30, stay: 15 },
  ],
};

const nightTrips = (city: string): readonly ShareTrip[] => {
  if (NIGHT[city]) return NIGHT[city];
  const key = Object.keys(NIGHT).find((name) => city.includes(name));
  return NIGHT[key ?? "amsterdam"] ?? [];
};
