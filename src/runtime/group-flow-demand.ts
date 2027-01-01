// A walking time budget and optional local visits. Admission happens at the source, before
// leaving the place count. Once admitted, every party finishes the real route, even across a
// drop in demand. Through trips spend the same corridor budget as local trips.
import { drawUnitForKey } from "../kernel/stochastic.js";
import type { Journey, JourneyWorld } from "./group-flow-journey-types.js";
import type { FlowLeg } from "./group-flow-rides.js";
import type { NavigationSpec } from "../schema/movement.js";

type Profile = NonNullable<NavigationSpec["flow_demand"]>;
interface Pool {
  rule: Profile["visits"][number];
  available: Journey[];
  next: number;
  credit: number;
}
const edge = (a: number, b: number) => Math.min(a, b) * 0x1000000 + Math.max(a, b);

export class WalkingDemand {
  private readonly edges = new Map<number, Pool>();
  private readonly visits = new Map<Journey, Pool>();
  private readonly pools: Pool[];
  private readonly start: number;
  private room = 0;
  private readonly due = new Map<number, Journey[]>();

  constructor(private readonly world: JourneyWorld, private readonly profile: Profile, journeys: Journey[]) {
    this.start = world.simfile.variables.local_minute?.initial ?? 0;
    const byCohort = new Map<string, Pool>();
    this.pools = profile.visits.map(rule => {
      const pool: Pool = { rule, available: [], next: 0, credit: 0 };
      for (const id of rule.cohorts) byCohort.set(id, pool);
      for (const [a, b] of rule.edges ?? []) this.edges.set(edge(a, b), pool);
      return pool;
    });
    for (const j of journeys) {
      const pool = byCohort.get(world.members.cohortOf(j.leader)!);
      if (!pool || j.outing) continue;
      this.visits.set(j, pool);
      pool.available.push(j);
      j.due = Infinity;
    }
    for (const pool of this.pools) {
      const list = pool.available;
      for (let i = list.length - 1; i > 0; i--) {
        const k = Math.floor(drawUnitForKey(world.seed + ":depart:" + list[i]!.id) * (i + 1));
        [list[i], list[k]] = [list[k]!, list[i]!];
      }
    }
  }

  begin(tick: number): void {
    const dt = this.world.secondsPerTick, time = this.start + tick * dt / 60;
    const hour = Math.floor(time / 60) % 24;
    // Begin tapering ahead of a quieter hour. In-flight walkers still count until arrival.
    const now = this.profile.walkers[hour]!, next = this.profile.walkers[(hour + 1) % 24]!;
    const taper = Math.max(0, (time % 60 - 45) / 15);
    this.room = now - Math.max(0, now - next) * taper - this.world.flows.population;
    for (const pool of this.pools) {
      const arrival = time + (pool.rule.approach_seconds ?? 0) / 60;
      const rate = pool.rule.departures?.[Math.floor(arrival / 60) % 24];
      if (rate !== undefined) pool.credit = Math.min(Math.max(2, rate / 60), pool.credit + rate * dt / 3600);
    }
    for (const j of this.due.get(tick) ?? []) this.visits.get(j)!.available.push(j);
    this.due.delete(tick);
  }

  // Keep the place count, packed identity and agenda unchanged until a later wake.
  defer(j: Journey, tick: number, route?: readonly number[]): boolean {
    if (this.room >= j.members.length / 2 && (!route || this.admit(route, j.members.length))) return false;
    return this.retry(j, tick);
  }

  private retry(j: Journey, tick: number) {
    j.due = tick + Math.ceil((300 + j.index % 420) / this.world.secondsPerTick);
    return true;
  }

  // Reserve the party once at departure, including access and egress walks. Once out,
  // they can always finish, even if a quieter hour starts before reaching their rack.
  deferRide(j: Journey, tick: number, legs: readonly FlowLeg[]): boolean {
    const first = legs[0]!, last = legs[legs.length - 1]!;
    if (first.profile !== undefined && last.profile !== undefined) return false;
    const route = first.profile === undefined ? first.route : last.route;
    if (first === last || first.profile !== undefined || last.profile !== undefined) return this.defer(j, tick, route);
    if (this.admit(first.route, j.members.length, last.route)) return false;
    return this.retry(j, tick);
  }

  private admit(route: readonly number[], count: number, exit?: readonly number[]): boolean {
    if (this.room < count / 2) return false;
    const crossed = new Set<Pool>();
    for (const leg of exit ? [route, exit] : [route]) for (let i = 1; i < leg.length; i++) {
      const pool = this.edges.get(edge(leg[i - 1]!, leg[i]!));
      if (!pool) continue;
      if (pool.credit < count) return false;
      crossed.add(pool);
    }
    for (const pool of crossed) pool.credit -= count;
    this.room -= count;
    return true;
  }

  release(launch: (j: Journey, to: string, route: readonly number[], speed: number) => void): void {
    for (const pool of this.pools) {
      const list = pool.available, local = !!pool.rule.departures;
      let attempts = Math.min(list.length - pool.next, 80);
      while (attempts-- > 0 && (local ? pool.credit >= 1 : this.room >= 1)) {
        const j = list[pool.next++]!;
        const start = this.world.members.start(j.leader)!;
        const to = j.place === start ? this.world.members.anchor(j.leader, pool.rule.anchor) : start;
        const path = to && this.world.walkRoute(j.place!, to, local);
        if (!to || !path || path.route.length < 2) continue;
        if (!local && !this.admit(path.route, j.members.length)) { list.push(j); continue; }
        if (local) { pool.credit -= j.members.length; this.room -= j.members.length; }
        const speed = this.world.members.parameters(j.leader)!.walkSpeed ?? this.world.simfile.movement?.walk_speed ?? 1.34;
        launch(j, to, path.route, speed * this.world.secondsPerTick);
      }
      if (pool.next > 512 && pool.next * 2 > list.length) {
        list.splice(0, pool.next);
        pool.next = 0;
      }
    }
  }

  rest(j: Journey, tick: number): boolean {
    const pool = this.visits.get(j);
    if (!pool) return false;
    const u = drawUnitForKey(this.world.seed + ":" + j.id + ":" + tick);
    const until = tick + Math.max(1, Math.ceil(pool.rule.stay_minutes * (0.75 + u / 2) * 60 / this.world.secondsPerTick));
    const list = this.due.get(until);
    if (list) list.push(j);
    else this.due.set(until, [j]);
    return true;
  }
}
