import type { Journey } from "./group-flow-journey-types.js";

interface Contribution {
  travel: number;
  place?: string;
  count: number;
  offsets?: Record<string, number>;
  claimed?: readonly string[];
}

/** Replace one group's contribution to the census. Only outings can subtract
 * members from other places, so ordinary journeys need just one place and count. */
export class JourneyCounts {
  private readonly stamps: Contribution[] = [];
  private readonly at: Record<string, number> = {};
  private travelling = 0;
  constructor(private readonly own: ReadonlyMap<string, Journey>, private readonly away: Map<string, Journey>) {}

  counts(): { at: Record<string, number>; travelling: number } {
    const at: Record<string, number> = {};
    for (const place in this.at) if (this.at[place]! > 0) at[place] = this.at[place]!;
    return { at, travelling: this.travelling };
  }

  update(journey: Journey): void {
    let outings: Set<Journey> | undefined;
    if (!journey.outing && this.away.size) for (const member of journey.members) {
      const outing = this.away.get(member);
      if (outing) (outings ??= new Set()).add(outing);
    }
    this.replace(journey);
    if (outings) for (const outing of outings) this.replace(outing);
  }

  private placed(place: string, count: number): void {
    const next = (this.at[place] ?? 0) + count;
    if (next === 0) delete this.at[place];
    else this.at[place] = next;
  }

  private replace(journey: Journey): void {
    const stamp = this.stamps[journey.index] ??= { travel: 0, count: 0 };
    this.travelling -= stamp.travel;
    if (stamp.place !== undefined) this.placed(stamp.place, -stamp.count);
    if (stamp.offsets) for (const place in stamp.offsets) this.placed(place, -stamp.offsets[place]!);
    if (stamp.claimed) for (const member of stamp.claimed) if (this.away.get(member) === journey) this.away.delete(member);

    const { hop, place, members } = journey;
    stamp.count = members.length;
    stamp.travel = hop && hop.kind !== "walk" ? members.length : 0;
    if (!journey.outing) {
      stamp.place = hop ? undefined : place;
      if (stamp.place !== undefined) this.placed(stamp.place, members.length);
    } else if (hop || place !== journey.home) {
      // Splitting a group replaces its member array. Keep the previous array until
      // the next update so we release every member, including those who split off.
      stamp.claimed = members;
      const offsets: Record<string, number> = {};
      if (!hop && place !== undefined) offsets[place] = members.length;
      for (const member of members) {
        this.away.set(member, journey);
        const own = this.own.get(member);
        if (own?.hop) stamp.travel--;
        else if (own?.place !== undefined) offsets[own.place] = (offsets[own.place] ?? 0) - 1;
      }
      for (const id in offsets) this.placed(id, offsets[id]!);
      stamp.offsets = offsets;
    } else {
      stamp.claimed = undefined;
      stamp.offsets = undefined;
    }
    this.travelling += stamp.travel;
  }
}
