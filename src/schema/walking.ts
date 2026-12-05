import type { Simfile } from "./model.js";

type WalkingWorld = Pick<Simfile, "actors" | "movement" | "navigation" | "places" | "presence">;

/** The speed, in metres per second, of an actor's derived walks: its own, else the world's. */
export const actorWalkSpeed = (world: WalkingWorld, actor: string): number | undefined =>
  world.actors?.[actor]?.walk_speed ?? world.movement?.walk_speed;

/**
 * The navigation node an actor stands at in a place: its `foot_places` spot there, its
 * `foot_starts` spot at the place it starts in, else the place's own point.
 */
export const standingNode = (world: WalkingWorld, actor: string, place: string): number | undefined =>
  world.navigation?.foot_places?.[actor]?.[place]
  ?? (world.presence[actor] === place ? world.navigation?.foot_starts?.[actor] : undefined)
  ?? world.places[place]?.at;

/** Whether a move of this actor between these places can be walked without a declared route. */
export const canDeriveWalk = (world: WalkingWorld, actor: string, from: string, to: string): boolean => {
  if (from === to || actorWalkSpeed(world, actor) === undefined) return false;
  const start = standingNode(world, actor, from), end = standingNode(world, actor, to);
  return start !== undefined && end !== undefined && start !== end;
};
