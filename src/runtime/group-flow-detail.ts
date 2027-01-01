// Optional observer. The browser asks for a self-contained snapshot, including after a seek.
// Keep one place code per member, updating only journeys that changed since the previous read.
import { memberId } from "../schema/cohorts.js";
import type { Journey, JourneyWorld } from "./group-flow-journey-types.js";

export interface FlowWalk {
  readonly members: string[];
  readonly to: string;
  readonly start: string;
  readonly anchors: Record<string, string>;
  /** Polyline traversed this tick, in map x,z coordinates. */
  readonly path: number[];
  /** Preceding vertices in reverse order, for queueing along the same route. */
  readonly approach: number[];
}

export interface FlowDetail {
  readonly version: 1;
  readonly walks: FlowWalk[];
  /** One code unit per cohort member. Zero means away, positive codes are one-based place indices. */
  readonly stays: Record<string, string>;
  readonly places: string[];
  /** Same encoding as stays, by cohort and anchor name. */
  readonly bindings: Record<string, Record<string, string>>;
}

interface Locations {
  codes: Uint16Array;
  text?: string;
}

function pack(codes: Uint16Array): string {
  let text = "";
  for (let i = 0; i < codes.length; i += 8192) text += String.fromCharCode(...codes.subarray(i, i + 8192));
  return text;
}

export class FlowObserverV1 {
  private readonly bindings: FlowDetail["bindings"] = {};
  private readonly codes = new Map<string, number>();
  private readonly locations = new Map<string, Locations>();
  private readonly dirty = new Set<Journey>();
  private readonly places: string[];

  constructor(private readonly world: JourneyWorld, private readonly journeys: readonly Journey[]) {
    this.places = Object.keys(world.simfile.places).sort();
    if (this.places.length > 65535) throw new RangeError("flowDetail v1 supports at most 65535 places");
    this.places.forEach((place, i) => this.codes.set(place, i + 1));
    const rows = new Map<string, Map<string, Uint16Array>>();
    for (const journey of journeys) if (!journey.outing) {
      this.changed(journey);
      const { cohort } = journey.roster;
      for (const index of journey.members) {
        let anchors = rows.get(cohort);
        if (!anchors) rows.set(cohort, anchors = new Map());
        world.members.anchorPlaces(memberId(cohort, index), (name, place) => {
          let row = anchors.get(name);
          if (!row) anchors.set(name, row = new Uint16Array(world.members.cohort(cohort)!.count));
          row[index] = this.codes.get(place) ?? 0;
        });
      }
    }
    for (const [id, anchors] of rows) this.bindings[id] = Object.fromEntries([...anchors].map(([key, row]) => [key, pack(row)]));
  }

  changed(journey: Journey): void { this.dirty.add(journey); }

  // An outing can temporarily claim members from several home groups. Resolve
  // its dirty members against this tick's claims before the next reassignment.
  // Leave encoding and path construction until an actual snapshot is requested.
  flushLocations(): void {
    for (const journey of this.dirty) for (const index of journey.members) {
      const { cohort, own, away } = journey.roster;
      const current = away.get(index) ?? own[index];
      let row = this.locations.get(cohort);
      if (!row) {
        row = { codes: new Uint16Array(this.world.members.cohort(cohort)!.count) };
        this.locations.set(cohort, row);
      }
      const code = current?.place !== undefined && !current.hop ? this.codes.get(current.place) ?? 0 : 0;
      if (row.codes[index] !== code) {
        row.codes[index] = code;
        row.text = undefined;
      }
    }
    this.dirty.clear();
  }

  private update(): Record<string, string> {
    this.flushLocations();
    const stays: Record<string, string> = {};
    for (const [id, row] of this.locations) stays[id] = row.text ??= pack(row.codes);
    return stays;
  }

  snapshot(): FlowDetail {
    const walks: FlowWalk[] = [];
    this.world.flows.eachWalk((owner, path, approach) => {
      const journey = this.journeys[owner]!;
      if (journey.hop?.kind !== "walk") return;
      const { cohort, own, away } = journey.roster;
      const members = journey.members.filter(index => (away.get(index) ?? own[index]) === journey).map(index => memberId(cohort, index));
      if (!members.length) return;
      const first = members[0]!, anchors: Record<string, string> = {};
      this.world.members.anchorPlaces(first, (name, place) => { anchors[name] = place; });
      walks.push({ members, path, approach, to: journey.hop.to, start: this.world.members.start(first)!, anchors });
    });
    return { version: 1, walks, stays: this.update(), places: this.places.slice(), bindings: this.bindings };
  }
}
