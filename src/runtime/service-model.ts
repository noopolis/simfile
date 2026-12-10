/** The shapes ScheduledServices keeps per line, body run, rider booking and boarding transition. */
import type { RideSpec, ServiceSpec } from "../schema/movement.js";
import type { FootJourney } from "./foot-journey.js";
import type { FootPose } from "./types.js";

export interface Line {
  spec: ServiceSpec;
  index: Map<string, number>;
  offsets: number[];
  duration: number;
  hours?: { from: number; to: number; depot: number };
}
export const daySeconds = 86400;
export const secondsOf = (time: string) => Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60;
// A service with hours runs from their start until their end, wrapping past midnight.
export function open(line: Line, simTime?: number): boolean {
  if (!line.hours || simTime === undefined) return true;
  const t = ((simTime % daySeconds) + daySeconds) % daySeconds, { from, to } = line.hours;
  return from < to ? t >= from && t < to : t >= from || t < to;
}
export interface Run {
  id: string;
  line: string;
  lapStop: number;
  visitedLapStop: boolean;
  index: number;
  lap: number;
  since: number;
  moving: boolean;
  fraction: number;
  motion?: { origin: number; steps: number[] };
  passengers: Set<string>;
  closed?: boolean;
  parked?: boolean;
}
export interface Booking {
  binding: RideSpec;
  board: number;
  alight: number;
  duration: number;
  departure: number;
  exit?: number;
  reverse: boolean;
  walk?: FootJourney;
  run?: Run;
}
export interface Transition extends Partial<FootPose> {
  kind: "service.boarded" | "service.alighted";
  causes?: readonly string[];
  agent: string;
  body: string;
  service: string;
  stop: string;
}

