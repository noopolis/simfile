// Turns cohort goals into departure slices. People are indoors except while a slice is on its walk.

import { parseDurationSeconds } from "../kernel/duration.js";
import type { Simfile } from "../schema/model.js";

const SLICES = 16;

export interface TripPacket {
  id: string;
  count: number;
  route: number[];
  speed: number;
  spacing: number;
  loop: false;
  departTick: number;
  startedMetres: number;
  /** Place the slice is standing in before it leaves, and where it stands after it arrives. */
  fromPlace?: string;
  toPlace?: string;
  /** Slices of one cohort share a chain. seq is the leg, so a later leg replaces an earlier stay. */
  chain?: string;
  seq?: number;
}

const clockMinutes = (raw: unknown): { mid: number; spread: number } | undefined => {
  if (typeof raw === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(raw)) {
    const [hours, minutes] = raw.split(":").map(Number);
    return { mid: (hours ?? 0) * 60 + (minutes ?? 0), spread: 0 };
  }
  if (!raw || typeof raw !== "object") return undefined;
  if ("uniform" in raw && Array.isArray(raw.uniform)) {
    const low = clockMinutes(raw.uniform[0]);
    const high = clockMinutes(raw.uniform[1]);
    if (!low || !high) return undefined;
    return { mid: (low.mid + high.mid) / 2, spread: Math.abs(high.mid - low.mid) / 2 };
  }
  if ("normal" in raw && Array.isArray(raw.normal)) {
    const mid = clockMinutes(raw.normal[0]);
    const error = typeof raw.normal[1] === "string" ? parseDurationSeconds(raw.normal[1]) / 60 : 0;
    if (!mid) return undefined;
    return { mid: mid.mid, spread: error };
  }
  return undefined;
};

const routeMetres = (route: readonly number[], nodes: readonly { x: number; z: number }[]): number => {
  let length = 0;
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = nodes[route[i]!];
    const b = nodes[route[i + 1]!];
    if (a && b) length += Math.max(0.5, Math.hypot(b.x - a.x, b.z - a.z));
  }
  return length;
};

/** One walking slice per cohort leg, spread across the goal's arrival window. */
export const scheduledTripPackets = (
  simfile: Simfile,
  nodes: readonly { x: number; z: number }[],
  spacing: number,
  secondsPerTick: number,
  placeNode: (placeId: string | undefined) => number | undefined,
  resolvePlaceId: (ref: string | Record<string, number> | undefined, anchors: Record<string, string[] | Record<string, number>>) => string | undefined,
  shortest: (from: number, to: number) => number[] | undefined
): TripPacket[] => {
  // Cohort clocks are already shifted so 00:00 is the session start.
  const minutesPerTick = secondsPerTick / 60;
  const packets: TripPacket[] = [];
  for (const [id, cohort] of Object.entries(simfile.cohorts ?? {})) {
    const startKey = cohort.start ?? Object.keys(cohort.anchors)[0];
    if (!startKey) continue;
    const originPlace = resolvePlaceId(firstPlace(cohort.anchors[startKey]), cohort.anchors);
    let here = placeNode(originPlace);
    let herePlace = originPlace;
    if (here === undefined) continue;
    const metresPerSecond = typeof cohort.params.walk_speed === "number" ? cohort.params.walk_speed : 1.2;
    let leg = 0;
    let outRoute: number[] | undefined;
    let tripFrom: string | undefined;
    let tripTo: string | undefined;
    for (const goal of cohort.goals) {
      const nextPlace = resolvePlaceId(goal.at, cohort.anchors);
      const next = placeNode(nextPlace);
      const arrival = clockMinutes(goal.by);
      const departGate = arrival ? undefined : clockMinutes(goal.not_before);
      const when = arrival ?? departGate;
      if (next === undefined || next === here || !when) continue;
      const route = shortest(here, next);
      const fromPlace = herePlace;
      here = next;
      herePlace = nextPlace;
      leg += 1;
      if (!route || route.length < 2) continue;
      if (!outRoute) { outRoute = route; tripFrom = fromPlace; tripTo = nextPlace; }
      const length = routeMetres(route, nodes);
      const believed = takesMinutes(goal.takes);
      const early = typeof goal.early === "string" ? parseDurationSeconds(goal.early) / 60 : 0;
      const travelMinutes = believed ?? length / metresPerSecond / 60;
      const legSpeed = length / Math.max(1, travelMinutes * 60) * secondsPerTick;
      const travelTicks = length / Math.max(0.05, legSpeed);
      const window = { mid: when.mid, spread: when.spread + early / 2 };
      const base = Math.floor(cohort.count / SLICES);
      let left = cohort.count;
      for (let slice = 0; slice < SLICES; slice += 1) {
        const count = slice === SLICES - 1 ? left : Math.min(left, base);
        left -= count;
        if (count <= 0) continue;
        const shift = ((slice + 0.5) / SLICES - 0.5) * 2 * window.spread;
        const departMinute = departGate ? window.mid + shift : window.mid + shift - travelMinutes;
        const departTick = departMinute / minutesPerTick;
        const startedMetres = departTick < 0 ? Math.min(length, -departTick * legSpeed) : 0;
        if (departTick + travelTicks <= 0) continue;
        packets.push({
          id: `${id}.${leg}.${slice}`, count, route, speed: legSpeed, spacing, loop: false,
          departTick: Math.max(0, departTick), startedMetres,
          fromPlace, toPlace: nextPlace, chain: `${id}.${slice}`, seq: leg,
        });
      }
    }
    if (outRoute && outRoute.length >= 2) {
      const back = [...outRoute].reverse();
      const clock = simfile.variables.local_minute?.initial ?? 0;
      const args = [clock, minutesPerTick, spacing, secondsPerTick, nodes] as const;
      // Lunch, a short shop, school pickup, and an evening trip out. Counts are shares of the cohort.
      const from = tripFrom ?? originPlace ?? "";
      const to = tripTo ?? herePlace ?? from;
      pushShare(packets, `${id}.lunch`, cohort.count, 0.22, back, outRoute, 12 * 60 + 10, 55, 12, 25, to, from, ...args);
      pushShare(packets, `${id}.shop`, cohort.count, 0.12, outRoute, back, 12 * 60 + 40, 50, 14, 25, from, to, ...args);
      pushShare(packets, `${id}.pickup`, cohort.count, 0.1, back, outRoute, 15 * 60 + 20, 35, 12, 25, to, from, ...args);
      pushShare(packets, `${id}.evening`, cohort.count, 0.28, outRoute, back, 18 * 60 + 50, 70, 15, 25, from, to, ...args);
      const city = (simfile.name ?? "").toLowerCase();
      for (const trip of nightTrips(city)) {
        pushShare(packets, `${id}.${trip.id}`, cohort.count, trip.share, outRoute, back, trip.mid, trip.spread, trip.travel, trip.stay, from, to, ...args);
      }
    }
  }
  return packets;
};

interface NightTrip { id: string; share: number; mid: number; spread: number; travel: number; stay: number }

// Shares of each cohort that are out during the night. Windows are wall-clock minutes.
// Sized from each city's late service: Amsterdam night buses, Berlin clubs, Paris Noctilien,
// Tokyo's last and first trains, Florence's quiet nights, Pompeii's taverns and bakers.
const NIGHT: Record<string, readonly NightTrip[]> = {
  amsterdam: [
    { id: "late-evening", share: 0.12, mid: 21 * 60 + 20, spread: 40, travel: 12, stay: 40 },
    { id: "nightlife", share: 0.14, mid: 23 * 60 + 20, spread: 70, travel: 14, stay: 60 },
    { id: "night-bus", share: 0.08, mid: 1 * 60 + 10, spread: 50, travel: 16, stay: 25 },
    { id: "late-night", share: 0.05, mid: 2 * 60 + 40, spread: 40, travel: 14, stay: 30 },
    { id: "late-shift", share: 0.04, mid: 21 * 60 + 50, spread: 25, travel: 18, stay: 420 },
    { id: "early", share: 0.07, mid: 5 * 60 + 5, spread: 35, travel: 14, stay: 20 },
  ],
  berlin: [
    { id: "nightlife", share: 0.16, mid: 22 * 60 + 30, spread: 70, travel: 14, stay: 80 },
    { id: "clubs", share: 0.12, mid: 1 * 60 + 10, spread: 80, travel: 14, stay: 90 },
    { id: "night-bus", share: 0.07, mid: 3 * 60, spread: 40, travel: 16, stay: 25 },
    { id: "late-shift", share: 0.04, mid: 22 * 60, spread: 25, travel: 18, stay: 420 },
    { id: "early", share: 0.06, mid: 5 * 60, spread: 30, travel: 14, stay: 20 },
  ],
  paris: [
    { id: "nightlife", share: 0.13, mid: 22 * 60 + 20, spread: 55, travel: 14, stay: 55 },
    { id: "noctilien", share: 0.1, mid: 0 * 60 + 50, spread: 55, travel: 18, stay: 30 },
    { id: "late-night", share: 0.05, mid: 2 * 60 + 40, spread: 35, travel: 14, stay: 30 },
    { id: "late-shift", share: 0.04, mid: 21 * 60 + 40, spread: 25, travel: 16, stay: 430 },
    { id: "bakers", share: 0.07, mid: 4 * 60 + 40, spread: 30, travel: 12, stay: 20 },
  ],
  tokyo: [
    { id: "last-train", share: 0.2, mid: 23 * 60 + 35, spread: 30, travel: 16, stay: 12 },
    { id: "after-last", share: 0.05, mid: 1 * 60, spread: 30, travel: 14, stay: 25 },
    { id: "night-bus", share: 0.04, mid: 2 * 60 + 30, spread: 30, travel: 16, stay: 25 },
    { id: "late-shift", share: 0.05, mid: 22 * 60, spread: 20, travel: 18, stay: 400 },
    { id: "first-train", share: 0.1, mid: 5 * 60, spread: 25, travel: 16, stay: 15 },
  ],
  florence: [
    { id: "passeggiata", share: 0.09, mid: 21 * 60 + 15, spread: 35, travel: 12, stay: 40 },
    { id: "late", share: 0.05, mid: 23 * 60 + 10, spread: 35, travel: 12, stay: 45 },
    { id: "night", share: 0.03, mid: 1 * 60 + 40, spread: 40, travel: 12, stay: 35 },
    { id: "market", share: 0.06, mid: 4 * 60 + 45, spread: 30, travel: 12, stay: 20 },
  ],
  pompeii: [
    { id: "taverns", share: 0.1, mid: 21 * 60, spread: 40, travel: 8, stay: 50 },
    { id: "watch", share: 0.04, mid: 0 * 60 + 40, spread: 50, travel: 8, stay: 30 },
    { id: "bakers", share: 0.08, mid: 4 * 60 + 15, spread: 30, travel: 8, stay: 15 },
  ],
};

const nightTrips = (city: string): readonly NightTrip[] => {
  if (NIGHT[city]) return NIGHT[city];
  const key = Object.keys(NIGHT).find((name) => city.includes(name));
  return NIGHT[key ?? "amsterdam"] ?? [];
};

const pushShare = (
  packets: TripPacket[],
  id: string,
  cohortCount: number,
  share: number,
  go: number[],
  back: number[],
  wallMid: number,
  spread: number,
  travelMinutes: number,
  stayMinutes: number,
  fromPlace: string,
  toPlace: string,
  clockStart: number,
  minutesPerTick: number,
  spacing: number,
  secondsPerTick: number,
  nodes: readonly { x: number; z: number }[],
): void => {
  const count = Math.round(cohortCount * share);
  if (count <= 0 || minutesPerTick <= 0) return;
  const mid = ((wallMid - Math.round(clockStart)) % 1440 + 1440) % 1440;
  const base = Math.floor(count / SLICES);
  let left = count;
  for (let slice = 0; slice < SLICES; slice += 1) {
    const sliceCount = slice === SLICES - 1 ? left : Math.min(left, base);
    left -= sliceCount;
    if (sliceCount <= 0) continue;
    const shift = ((slice + 0.5) / SLICES - 0.5) * 2 * spread;
    const departMinute = mid + shift - travelMinutes;
    for (const [suffix, route, later] of [["out", go, 0], ["back", back, travelMinutes + stayMinutes]] as const) {
      const length = routeMetres(route, nodes);
      const legSpeed = length / Math.max(1, travelMinutes * 60) * secondsPerTick;
      const travelTicks = length / Math.max(0.05, legSpeed);
      const departTick = (departMinute + later) / minutesPerTick;
      if (departTick + travelTicks <= 0) continue;
      const outbound = suffix === "out";
      packets.push({
        id: `${id}.${suffix}.${slice}`, count: sliceCount, route, speed: legSpeed, spacing, loop: false,
        departTick: Math.max(0, departTick), startedMetres: departTick < 0 ? Math.min(length, -departTick * legSpeed) : 0,
        fromPlace: outbound ? fromPlace : toPlace, toPlace: outbound ? toPlace : fromPlace,
        chain: `${id}.${slice}`, seq: outbound ? 0 : 1,
      });
    }
  }
};

const takesMinutes = (raw: unknown): number | undefined => {
  if (typeof raw === "string") return parseDurationSeconds(raw) / 60;
  if (raw && typeof raw === "object" && "about" in raw && typeof raw.about === "string") return parseDurationSeconds(raw.about) / 60;
  return undefined;
};

const firstPlace = (places: string[] | Record<string, number> | undefined): string | undefined => {
  if (!places) return undefined;
  return Array.isArray(places) ? places[0] : Object.keys(places)[0];
};
