// The flow sample of a tick of travelling groups: loads per link, split by the profile each group
// walks or rides, with the trips set off and the riders who entered each link.

import type { GroupFlowTick } from "./group-flow-world.js";
import type { FlowSample, LinkLoadSample } from "./types.js";

const byKey = ([a]: [string, unknown], [b]: [string, unknown]): number => a < b ? -1 : a > b ? 1 : 0;

/** The flows a tick of groups adds to the sample, or none when no group is on a link. Walk-only worlds keep their old shape. */
export const groupFlowSample = (tick: GroupFlowTick, byCorridor: Record<string, number> | undefined): FlowSample | undefined => {
  if (Object.keys(tick.loads).length === 0) return undefined;
  const rides = tick.rides;
  if (!rides) {
    return {
      byProfile: { walk: tick.travelling },
      byCorridor: { ...byCorridor },
      byLink: Object.fromEntries(Object.entries(tick.loads).sort(byKey).map(([link, load]) => {
        const [from, to] = link.split(">").map(Number) as [number, number];
        return [link, { link, corridor: link, from, to, load, capacity: load, byProfile: { walk: load } }];
      }))
    };
  }
  const profileOf = new Map<string, string>();
  for (const [profile, loads] of Object.entries(rides.loads)) for (const link of Object.keys(loads)) profileOf.set(link, profile);
  let riding = 0;
  const byProfile: Record<string, number> = {};
  for (const [profile, count] of Object.entries(rides.travelling).sort(byKey)) { byProfile[profile] = count; riding += count; }
  const byLink: Record<string, LinkLoadSample> = {};
  for (const [link, load] of Object.entries(tick.loads).sort(byKey)) {
    const [from, to] = link.split(">").map(Number) as [number, number];
    const profile = profileOf.get(link) ?? "walk";
    const entered = profile === "walk" ? undefined : rides.entered[profile]?.[link];
    byLink[link] = { link, corridor: link, from, to, load, capacity: load, byProfile: { [profile]: load }, ...(entered !== undefined && { entered: { [profile]: entered } }) };
  }
  for (const [profile, entered] of Object.entries(rides.entered)) {
    for (const [link, count] of Object.entries(entered)) {
      if (byLink[link] || count <= 0) continue;
      const [from, to] = link.split(">").map(Number) as [number, number];
      byLink[link] = { link, corridor: link, from, to, load: 0, capacity: 1, byProfile: {}, entered: { [profile]: count } };
    }
  }
  return {
    byProfile: { walk: Math.max(0, tick.travelling - riding), ...byProfile },
    byCorridor: { ...byCorridor },
    byLink: Object.fromEntries(Object.entries(byLink).sort(byKey)),
    trips: Object.fromEntries(Object.entries(rides.trips).sort(byKey))
  };
};
