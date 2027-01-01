// Gathers cohort members into travelling groups. Members who hold the same places for the day and
// leave within the same few minutes travel as one count, led by one of them. Cohorts that would use
// a private vehicle stay per person, unless that vehicle's profile rides in flow groups. The world's
// declared outings send a share of each start-and-away pair out and back as further groups.

import { memberId } from "../schema/cohorts.js";
import type { Simfile } from "../schema/model.js";
import type { NavigationOuting } from "../schema/movement.js";
import type { CohortMembers } from "./cohort-members.js";
import type { CompiledGoal } from "./goal-time.js";

/** Members leaving this close together travel as one group. */
const BUCKET_SECONDS = 600;
const SHARE_SLICE = 25, MAX_SLICES = 16, SHARE_GIVE_UP = 3600;
/** Minutes either side of an outing's window a member keeps free for the way there and back. */
const OUTING_MARGIN = 60;

export interface FlowGroupSpec {
  id: string;
  /** The member whose agenda, margins, walking speed and planner profile the group travels by. */
  leader: string;
  /** Member indices within the leader's cohort, in boarding order. */
  members: number[];
  start: string;
  /** Written goals in place of the leader's own: a shared trip out and back. */
  goals?: CompiledGoal[];
}

/** Whether a cohort travels as groups: a goal seeker that would take no private vehicle but one whose profile rides in flow groups. */
export const travelsAsGroups = (simfile: Pick<Simfile, "cohorts" | "policies" | "services" | "movement_profiles">, cohortId: string | undefined): boolean => {
  const policy = simfile.policies?.[simfile.cohorts?.[cohortId ?? ""]?.policy ?? ""];
  if (policy?.kind !== "goal_seeker") return false;
  const services = new Set(Object.values(simfile.services ?? {}).map((service) => service.mode));
  const grouped = (mode: string): boolean => mode === "walk" || services.has(mode) || simfile.movement_profiles?.[mode]?.flow_groups === true;
  return !Object.entries(policy.modes ?? {}).some(([mode, weight]) => weight > 0 && !grouped(mode));
};

/** The members who travel one by one: all of them, or with flow groups only those who would take a private vehicle. */
export function* perPersonMembers(simfile: Simfile, members: CohortMembers): Generator<string> {
  const flows = simfile.navigation?.flow_groups === true;
  for (const cohort of members.cohortIds) {
    if (flows && travelsAsGroups(simfile, cohort)) continue;
    for (let index = 0; index < members.cohort(cohort)!.count; index += 1) yield memberId(cohort, index);
  }
}

const push = <K, T>(map: Map<K, T[]>, key: K, value: T): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** Every travelling group of every cohort that travels as groups, in cohort and member order. */
export function* flowGroups(simfile: Simfile, members: CohortMembers): Generator<FlowGroupSpec> {
  const clockStart = Math.round(simfile.variables.local_minute?.initial ?? 0);
  const flexible = new Map(simfile.navigation?.flow_demand?.visits.flatMap(v => v.cohorts.map(id => [id, v] as const)));
  const shares = (simfile.navigation?.outings ?? []).map(outingTrip);
  for (const cohort of members.cohortIds) {
    if (!travelsAsGroups(simfile, cohort)) continue;
    const spec = members.cohort(cohort)!, goals = spec.goals.map((_, index) => index);
    // The time a member's day is grouped by: its first `by`, else its first later `not_before`.
    const byGoal = spec.goals.findIndex((goal) => goal.by !== undefined);
    const timedGoal = byGoal >= 0 ? byGoal : spec.goals.findIndex((goal, i) => i > 0 && goal.not_before !== undefined);
    const timedField = byGoal >= 0 ? "by" : "not_before";
    const visit = flexible.get(cohort);
    const windowSeconds = visit ? 86400 : spec.flow_window_seconds ?? BUCKET_SECONDS;
    const groups = new Map<string, { at: number; id: number; start: string }[]>();
    const pairs = new Map<string, number[]>();
    for (let index = 0; index < spec.count; index += 1) {
      // Only the draws grouping reads: the start, each goal's place and the one grouping time.
      const start = members.startAt(cohort, index);
      const places = visit ? [members.anchorAt(cohort, index, visit.anchor)] : goals.map((goal) => members.goalPlace(cohort, index, goal, 0));
      const at = timedGoal >= 0 ? members.goalTime(cohort, index, timedGoal, 0, timedField) ?? 0 : 0;
      push(groups, `${start}|${places.join("|")}|${Math.floor(at / windowSeconds)}`, { at, id: index, start });
      const away = places.find((place) => place !== start);
      if (away && !visit && shares.length) push(pairs, `${start}\u0000${away}`, index);
    }
    let n = 0;
    for (const list of groups.values()) {
      list.sort((a, b) => a.at - b.at);
      if (visit) {
        // Small independent parties can leave throughout the hour without moving a whole block at once.
        const party = !visit.departures ? 8 : Math.max(...visit.departures) < 300 ? 1 : 2;
        for (let i = 0; i < list.length; i += party) {
          yield { id: `${cohort}~${n++}`, leader: memberId(cohort, list[i]!.id), members: list.slice(i, i + party).map(row => row.id), start: list[i]!.start };
        }
        continue;
      }
      yield { id: `${cohort}~${n++}`, leader: memberId(cohort, list[Math.floor((list.length - 1) / 2)]!.id), members: list.map((entry) => entry.id), start: list[0]!.start };
    }
    groups.clear();
    if (visit) continue;
    const busy = new Map<number, Window[]>();
    for (const [pair, list] of pairs) {
      const [home, away] = pair.split("\u0000") as [string, string];
      for (const [t, trip] of shares.entries()) {
        const wanted = Math.round(list.length * trip.share);
        if (wanted <= 0) continue;
        const offset = (t * 7919) % list.length;
        // Nobody is out on two outings at once: members already out around this window are passed over.
        const window = { start: trip.mid - trip.spread - OUTING_MARGIN, minutes: 2 * (trip.spread + OUTING_MARGIN) + trip.stay };
        const chosen: number[] = [];
        for (let i = 0; i < list.length && chosen.length < wanted; i += 1) {
          const member = list[(offset + i) % list.length]!;
          if ((busy.get(member) ?? []).some((other) => overlaps(other, window))) continue;
          chosen.push(member);
          push(busy, member, window);
        }
        const count = chosen.length;
        const slices = Math.min(MAX_SLICES, Math.max(1, Math.ceil(count / SHARE_SLICE)));
        const [from, to] = trip.reverse ? [away, home] : [home, away];
        const mid = ((trip.mid - clockStart) % 1440 + 1440) % 1440;
        for (let slice = 0; slice < slices; slice += 1) {
          const group = chosen.slice(Math.floor(slice * count / slices), Math.floor((slice + 1) * count / slices));
          if (group.length === 0) continue;
          const arrive = mid + ((slice + 0.5) / slices - 0.5) * 2 * trip.spread;
          yield {
            id: `${cohort}~${n++}.${trip.id}`, leader: memberId(cohort, group[0]!), members: group, start: from,
            goals: [
              { index: 0, at: to, by: Math.round(arrive * 60) % 86400, late: 600, giveUp: SHARE_GIVE_UP, stay: trip.stay * 60 },
              { index: 1, at: from, late: 0, giveUp: SHARE_GIVE_UP, stay: 0 }
            ]
          };
        }
      }
    }
  }
}

interface Window { start: number; minutes: number }

/** Whether two windows of the day, each shorter than a day, share a minute (they may wrap past midnight). */
const overlaps = (a: Window, b: Window): boolean => {
  const gap = (((b.start - a.start) % 1440) + 1440) % 1440;
  return gap <= a.minutes || 1440 - gap <= b.minutes;
};

interface ShareTrip { id: string; share: number; mid: number; spread: number; stay: number; reverse?: boolean }

const outingTrip = (outing: NavigationOuting): ShareTrip => {
  const [hours, minutes] = outing.at.split(":").map(Number) as [number, number];
  return {
    id: outing.id, share: outing.share, mid: hours * 60 + minutes, spread: outing.spread_minutes,
    stay: outing.stay_minutes, reverse: outing.from === "away"
  };
};
