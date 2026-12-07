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
    let here = placeNode(resolvePlaceId(firstPlace(cohort.anchors[startKey]), cohort.anchors));
    if (here === undefined) continue;
    const metresPerSecond = typeof cohort.params.walk_speed === "number" ? cohort.params.walk_speed : 1.2;
    let leg = 0;
    let outRoute: number[] | undefined;
    for (const goal of cohort.goals) {
      const next = placeNode(resolvePlaceId(goal.at, cohort.anchors));
      const arrival = clockMinutes(goal.by);
      const departGate = arrival ? undefined : clockMinutes(goal.not_before);
      const when = arrival ?? departGate;
      if (next === undefined || next === here || !when) continue;
      const route = shortest(here, next);
      here = next;
      leg += 1;
      if (!route || route.length < 2) continue;
      outRoute ??= route;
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
          departTick: Math.max(0, departTick), startedMetres
        });
      }
    }
    if (outRoute && outRoute.length >= 2) {
      const back = [...outRoute].reverse();
      const clock = simfile.variables.local_minute?.initial ?? 0;
      // Lunch, a short shop, school pickup, and an evening trip out. Counts are shares of the cohort.
      pushShare(packets, `${id}.lunch`, cohort.count, 0.22, back, outRoute, 12 * 60 + 10, 55, 12, clock, minutesPerTick, spacing, secondsPerTick, nodes);
      pushShare(packets, `${id}.shop`, cohort.count, 0.12, outRoute, back, 12 * 60 + 40, 50, 14, clock, minutesPerTick, spacing, secondsPerTick, nodes);
      pushShare(packets, `${id}.pickup`, cohort.count, 0.1, back, outRoute, 15 * 60 + 20, 35, 12, clock, minutesPerTick, spacing, secondsPerTick, nodes);
      pushShare(packets, `${id}.evening`, cohort.count, 0.28, outRoute, back, 18 * 60 + 50, 70, 15, clock, minutesPerTick, spacing, secondsPerTick, nodes);
    }
  }
  return packets;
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
    for (const [suffix, route, later] of [["out", go, 0], ["back", back, travelMinutes + 25]] as const) {
      const length = routeMetres(route, nodes);
      const legSpeed = length / Math.max(1, travelMinutes * 60) * secondsPerTick;
      const travelTicks = length / Math.max(0.05, legSpeed);
      const departTick = (departMinute + later) / minutesPerTick;
      if (departTick + travelTicks <= 0) continue;
      packets.push({
        id: `${id}.${suffix}.${slice}`, count: sliceCount, route, speed: legSpeed, spacing, loop: false,
        departTick: Math.max(0, departTick), startedMetres: departTick < 0 ? Math.min(length, -departTick * legSpeed) : 0,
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
