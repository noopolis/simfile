// A flow group's trip on a profile that rides in flow groups: walk to where its vehicles stand when
// they are parked elsewhere (or, setting off from a place the profile cannot rest at, to the rest place
// nearest it), ride the profile's links, and park at the rest place nearest the goal on foot (or at the
// goal itself when the profile may rest there), walking the last stretch.

import type { Simfile } from "../schema/model.js";
import { placeRestAllowed } from "../schema/profiles.js";
import { DERIVED_WALK, type TravelOption } from "./goal-types.js";
import { shortestBy, type ProfileNetwork, type Route } from "./group-flow-profiles.js";

/** One stretch of a trip: ridden on a profile's network, or walked when `profile` is absent. */
export interface FlowLeg extends Route {
  readonly profile?: string;
  /** Units per tick. */
  readonly speed: number;
  /** The place the leg ends at. */
  readonly to: string;
}

export interface FlowRide {
  readonly legs: readonly FlowLeg[];
  readonly ticks: number;
  /** Where the vehicles stand once the trip ends, when not at the goal itself. */
  readonly parkAt?: string;
}

export interface RideWorld {
  readonly simfile: Simfile;
  readonly networks: ReadonlyMap<string, ProfileNetwork>;
  /** Walking speed in units per second for the stretches on foot. */
  readonly walkSpeed: number;
  readonly secondsPerTick: number;
  /** Walking links reversed with their lengths, to find the rest place nearest a goal on foot. */
  readonly walkBack: readonly (readonly { to: number; length: number }[])[];
  walkRoute(from: string, to: string): Route | undefined;
}

export class FlowRides {
  private readonly plans = new Map<string, FlowRide | undefined>();
  private readonly rests = new Map<string, string | undefined>();
  private readonly placeAt = new Map<number, string[]>();

  constructor(private readonly world: RideWorld) {
    for (const [id, place] of Object.entries(world.simfile.places).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (typeof place.at !== "number") continue;
      const list = this.placeAt.get(place.at) ?? [];
      list.push(id);
      this.placeAt.set(place.at, list);
    }
  }

  private nodeOf(place: string): number | undefined {
    const at = this.world.simfile.places[place]?.at;
    return typeof at === "number" ? at : undefined;
  }

  private restsAt(profile: string, place: string): boolean {
    const spec = this.world.simfile.movement_profiles?.[profile];
    const node = this.nodeOf(place);
    return node !== undefined && !!this.world.networks.get(profile)?.has(node) && placeRestAllowed(this.world.simfile.places[place]?.classes, spec?.rest_classes);
  }

  /** The rest place on the profile's network nearest `goal` on foot. */
  private restNear(profile: string, goal: string): string | undefined {
    const key = `${profile}\u0000${goal}`;
    if (this.rests.has(key)) return this.rests.get(key);
    const start = this.nodeOf(goal);
    let found: string | undefined;
    if (start !== undefined) {
      const hit = shortestBy(this.world.walkBack, start, (node) => (this.placeAt.get(node) ?? []).some((place) => this.restsAt(profile, place)));
      found = hit && (this.placeAt.get(hit.node) ?? []).find((place) => this.restsAt(profile, place));
    }
    this.rests.set(key, found);
    return found;
  }

  /**
   * The trip from `from` to `to` on `profile`, with the group's vehicles parked at `parked` (or with the
   * group when absent). Undefined when no vehicle can reach it: the group then walks.
   */
  plan(profile: string, from: string, to: string, parked: string | undefined): FlowRide | undefined {
    const key = `${profile}\u0000${from}\u0000${to}\u0000${parked ?? ""}`;
    if (this.plans.has(key)) return this.plans.get(key);
    const ride = this.compute(profile, from, to, parked);
    this.plans.set(key, ride);
    return ride;
  }

  private compute(profile: string, from: string, to: string, parked: string | undefined): FlowRide | undefined {
    const network = this.world.networks.get(profile);
    // Vehicles with a group at a place off the network stand at the rest place nearest it on foot.
    const home = parked === undefined && !this.restsAt(profile, from) ? this.restNear(profile, from) : undefined;
    const vehicles = parked ?? home ?? from;
    const start = this.nodeOf(vehicles);
    if (!network || start === undefined || !network.has(start) || from === to) return undefined;
    const spt = this.world.secondsPerTick, walk = this.world.walkSpeed * spt, ridden = network.speed * spt;
    const legs: FlowLeg[] = [];
    if (vehicles !== from) {
      const toVehicles = this.world.walkRoute(from, vehicles);
      if (!toVehicles) return undefined;
      legs.push({ ...toVehicles, speed: walk, to: vehicles });
    }
    const parkAt = this.restsAt(profile, to) ? undefined : this.restNear(profile, to);
    const end = parkAt ?? (this.restsAt(profile, to) ? to : undefined);
    const endNode = end === undefined ? undefined : this.nodeOf(end);
    if (end === undefined || endNode === undefined) return undefined;
    if (endNode !== start) {
      const ride = network.ride(start, endNode);
      if (!ride) return undefined;
      legs.push({ ...ride, profile, speed: ridden, to: end });
    }
    if (parkAt !== undefined && parkAt !== to) {
      const last = this.world.walkRoute(parkAt, to);
      if (!last) return undefined;
      legs.push({ ...last, speed: walk, to });
    }
    if (!legs.some((leg) => leg.profile !== undefined)) return undefined;
    const ticks = legs.reduce((sum, leg) => sum + leg.metres / Math.max(1e-6, leg.speed), 0);
    return { legs, ticks: Math.max(1, Math.ceil(ticks)), ...(parkAt !== undefined && parkAt !== to && { parkAt }) };
  }

  /** The derived way a riding group weighs: its ride, or a walk at walking speed when its vehicles cannot make it. */
  derived(profile: string, from: string, to: string, parked: string | undefined, through: boolean): TravelOption | undefined {
    const ride = through ? undefined : this.plan(profile, from, to, parked);
    if (ride) return { key: DERIVED_WALK, mode: profile, ticks: ride.ticks };
    const walk = this.world.walkRoute(from, to);
    return walk && { key: DERIVED_WALK, mode: "walk", ticks: Math.max(1, Math.ceil(walk.metres / (this.world.walkSpeed * this.world.secondsPerTick))) };
  }

  /** The legs a riding group sets off on, for the mode it chose, and the mode it travels by. */
  legs(profile: string, mode: string | undefined, from: string, to: string, parked: string | undefined, through: boolean): { legs: FlowLeg[]; mode: string } | undefined {
    const ride = mode === profile && !through ? this.plan(profile, from, to, parked) : undefined;
    if (ride) return { legs: [...ride.legs], mode: profile };
    const walk = this.world.walkRoute(from, to);
    return walk && walk.route.length >= 2 ? { legs: [{ ...walk, speed: this.world.walkSpeed * this.world.secondsPerTick, to }], mode: "walk" } : undefined;
  }
}
