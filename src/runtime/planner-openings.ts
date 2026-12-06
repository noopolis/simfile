import type { NavigationOpening } from "../schema/movement.js";
import type { ResolvedMovementProfile } from "../schema/profiles.js";

/** Expected wait in ticks for a uniform arrival at a cyclic timed opening. */
export const expectedOpeningWaitTicks = (opening: NavigationOpening): number => {
  const closed = opening.cycle_ticks - opening.open_ticks;
  return (closed * closed) / (2 * opening.cycle_ticks);
};

const openingApplies = (
  opening: NavigationOpening,
  moverClasses?: ReadonlySet<string>,
  linkClasses?: readonly string[]
): boolean => {
  if (!opening.classes || opening.classes.length === 0) return true;
  if (moverClasses && opening.classes.some((cls) => moverClasses.has(cls))) return true;
  if (linkClasses && opening.classes.some((cls) => linkClasses.includes(cls))) return true;
  return false;
};

/** Pre-indexed timed openings for fast per-link expected wait lookup in route planning. */
export class OpeningDelayIndex {
  private readonly bySection = new Map<string, NavigationOpening[]>();
  private readonly byNode = new Map<number, NavigationOpening[]>();
  readonly hasOpenings: boolean;

  constructor(openings: readonly NavigationOpening[] | undefined) {
    this.hasOpenings = (openings?.length ?? 0) > 0;
    for (const opening of openings ?? []) {
      if (opening.section !== undefined) {
        const list = this.bySection.get(opening.section) ?? [];
        list.push(opening);
        this.bySection.set(opening.section, list);
      }
      if (opening.node !== undefined) {
        const list = this.byNode.get(opening.node) ?? [];
        list.push(opening);
        this.byNode.set(opening.node, list);
      }
    }
  }

  /** Expected wait in ticks incurred when traversing a directed link into `to` (with optional `section` and `linkClasses`). */
  linkWaitTicks(
    from: number,
    section: string | undefined,
    linkClasses: readonly string[] | undefined,
    moverClasses?: ReadonlySet<string>
  ): number {
    if (!this.hasOpenings) return 0;
    let wait = 0;
    const nodeList = this.byNode.get(from);
    if (nodeList) {
      for (const opening of nodeList) {
        if (openingApplies(opening, moverClasses, linkClasses)) wait += expectedOpeningWaitTicks(opening);
      }
    }
    if (section !== undefined) {
      const sectionList = this.bySection.get(section);
      if (sectionList) {
        for (const opening of sectionList) {
          if (openingApplies(opening, moverClasses, linkClasses)) wait += expectedOpeningWaitTicks(opening);
        }
      }
    }
    return wait;
  }
}

/** Public profile metadata attached to a canonical route planner query. */
export const plannerProfilePublic = (
  profile: ResolvedMovementProfile,
  speed: number | undefined,
  ownSpots: Record<string, number>
): Record<string, unknown> => ({
  ...(profile.id !== undefined ? { profile: profile.id, ...(speed !== undefined && { speed }) }
    : speed !== undefined ? { walk_speed: speed } : {}),
  ...(Object.keys(ownSpots).length > 0 && { spots: ownSpots })
});
