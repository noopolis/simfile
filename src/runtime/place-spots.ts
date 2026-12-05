import type { Simfile } from "../schema/model.js";
import { canDeriveWalk, standingNode } from "../schema/walking.js";

/**
 * Moves the source declares, as actor, from and to: a rule's move from the actor's starting
 * place, and an actor's goals in order, the first from where it starts.
 */
const declaredMoves = (simfile: Simfile): [string, string, string][] => [
  ...Object.values(simfile.rules).flatMap((rule) => rule.do.flatMap((action) => action.action === "move" && !action.route
    ? [action.agent, ...(action.with ?? [])].flatMap((agent) =>
      simfile.presence[agent] === undefined ? [] : [[agent, simfile.presence[agent]!, action.to] as [string, string, string]])
    : [])),
  ...Object.entries(simfile.actors ?? {}).flatMap(([agent, actor]) => {
    const stops = [simfile.presence[agent], ...(actor.goals ?? []).map((goal) => goal.at)];
    return stops[0] === undefined ? [] : stops.slice(1).map((to, i) => [agent, stops[i]!, to!] as [string, string, string]);
  })
];

/**
 * The network nodes each place is drawn around: the ends of its declared walks and ride
 * transfers, the ends of walks derived for the moves the source declares, its starting
 * spots, and its own point when nothing else marks it. A node may repeat.
 */
export const placeSpotNodes = (simfile: Simfile): Map<string, number[]> => {
  const spots = new Map<string, number[]>();
  const mark = (place: string | undefined, node: number | undefined): void => {
    if (place === undefined || node === undefined || !simfile.navigation?.nodes[node]) return;
    spots.set(place, [...spots.get(place) ?? [], node]);
  };
  for (const route of Object.values(simfile.routes)) {
    const ride = route.ride && !("blocked" in route.ride) ? route.ride : undefined;
    const walk = route.walk && !("blocked" in route.walk) ? route.walk : undefined;
    mark(route.from, (walk?.via ?? ride?.access?.via)?.[0]?.[1]);
    mark(route.to, (walk?.via ?? ride?.exit?.via)?.at(-1)?.[1]);
  }
  const declared = new Set(Object.values(simfile.routes).flatMap((route) =>
    [`${route.from}>${route.to}`, ...(route.direction === "bidirectional" ? [`${route.to}>${route.from}`] : [])]));
  const derived = new Set<string>();
  for (const [agent, from, to] of declaredMoves(simfile)) {
    const key = JSON.stringify([agent, from, to]);
    if (derived.has(key) || declared.has(`${from}>${to}`) || !canDeriveWalk(simfile, agent, from, to)) continue;
    derived.add(key);
    mark(from, standingNode(simfile, agent, from));
    mark(to, standingNode(simfile, agent, to));
  }
  for (const [agent, node] of Object.entries(simfile.navigation?.foot_starts ?? {})) mark(simfile.presence[agent], node);
  // Kept as recorded: this marks each actor's id, not the place, with its foot_places spots.
  for (const [actor, byPlace] of Object.entries(simfile.navigation?.foot_places ?? {}))
    for (const node of Object.values(byPlace)) mark(actor, node);
  for (const [id, place] of Object.entries(simfile.places)) if (!spots.has(id)) mark(id, place.at);
  return spots;
};
