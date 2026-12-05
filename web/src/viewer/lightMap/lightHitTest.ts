/** What sits under a screen point, in the order a viewer reads the map: walkers, bodies, places. */
export type LightHit =
  | { readonly kind: "actor"; readonly id: string }
  | { readonly kind: "body"; readonly id: string; readonly nodeId?: string }
  | { readonly kind: "place"; readonly id: string };

/** Screen-space targets recorded by the last draw, in CSS pixels. */
export interface LightHitTargets {
  readonly actorIds: readonly string[];
  /** Interleaved x, y per actor. */
  readonly actorXY: Float64Array;
  readonly actorRadius: number;
  readonly bodies: readonly {
    readonly halfLength: number;
    readonly halfWidth: number;
    readonly heading: number;
    readonly id: string;
    readonly nodeId?: string;
    readonly x: number;
    readonly y: number;
  }[];
  readonly places: readonly {
    readonly id: string;
    readonly x0: number;
    readonly x1: number;
    readonly y0: number;
    readonly y1: number;
  }[];
}

export const emptyHitTargets = (): LightHitTargets => ({
  actorIds: [],
  actorRadius: 0,
  actorXY: new Float64Array(0),
  bodies: [],
  places: [],
});

/** Extra reach around small marks so a 3px dot is still easy to click. */
const minimumReachPx = 9;

export const hitTestLightMap = (
  targets: LightHitTargets,
  x: number,
  y: number,
): LightHit | undefined => {
  const reach = Math.max(minimumReachPx, targets.actorRadius + 3);
  let bestIndex = -1;
  let bestDistance = reach * reach;
  for (let index = 0; index < targets.actorIds.length; index += 1) {
    const dx = targets.actorXY[index * 2]! - x;
    const dy = targets.actorXY[index * 2 + 1]! - y;
    const distance = dx * dx + dy * dy;
    if (distance <= bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  if (bestIndex >= 0) return { id: targets.actorIds[bestIndex]!, kind: "actor" };

  for (let index = targets.bodies.length - 1; index >= 0; index -= 1) {
    const body = targets.bodies[index]!;
    const cos = Math.cos(body.heading);
    const sin = Math.sin(body.heading);
    const dx = x - body.x;
    const dy = y - body.y;
    // Screen y points down, so the body's screen heading is mirrored.
    const along = dx * cos - dy * sin;
    const across = dx * sin + dy * cos;
    if (Math.abs(along) <= body.halfLength + 3 && Math.abs(across) <= body.halfWidth + 3) {
      return body.nodeId === undefined
        ? { id: body.id, kind: "body" }
        : { id: body.id, kind: "body", nodeId: body.nodeId };
    }
  }

  for (let index = targets.places.length - 1; index >= 0; index -= 1) {
    const place = targets.places[index]!;
    if (x >= place.x0 && x <= place.x1 && y >= place.y0 && y <= place.y1) {
      return { id: place.id, kind: "place" };
    }
  }
  return undefined;
};

/** The node a click selects, if any: bodies without a node only show their name. */
export const selectionForHit = (hit: LightHit | undefined): string | undefined => {
  if (hit === undefined) return undefined;
  if (hit.kind === "body") return hit.nodeId;
  return hit.id;
};
