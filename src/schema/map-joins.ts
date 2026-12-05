import { mapError, NEAR_METRES, type IssuePath } from "./map-model.js";

/** A distinct position of a map file: a named point or a way vertex, with what readers call it. */
export interface JoinSite {
  readonly at: readonly [number, number, number];
  /** How a message names it, for example `point oak (features.0)`. */
  readonly label: string;
  readonly origin: IssuePath;
  /** True when a way marked as a bridge or tunnel passes here, so it may cross above or below another point. */
  readonly crossing: boolean;
}

const byPosition = (a: JoinSite, b: JoinSite): number => a.at[0] - b.at[0] || a.at[2] - b.at[2] || a.at[1] - b.at[1];
const cell = (x: number, z: number): string => `${Math.floor(x / NEAR_METRES)},${Math.floor(z / NEAR_METRES)}`;

/**
 * Map file ways join only where positions match exactly, so a near-miss would silently
 * leave two ways apart. Refuses two positions within 3 cm of each other on the ground
 * plan, unless they are at different elevations and one of them is on a bridge or tunnel.
 */
export const checkJoins = (sites: readonly JoinSite[]): void => {
  const grid = new Map<string, JoinSite[]>();
  for (const site of [...sites].sort(byPosition)) {
    const [x, , z] = site.at;
    const column = Math.floor(x / NEAR_METRES), row = Math.floor(z / NEAR_METRES);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const other of grid.get(`${column + dx},${row + dz}`) ?? []) {
          const across = Math.sqrt((other.at[0] - x) ** 2 + (other.at[2] - z) ** 2);
          if (across > NEAR_METRES || byPosition(other, site) === 0) continue;
          if (other.at[1] !== site.at[1] && (other.crossing || site.crossing)) continue;
          if (across === 0) {
            const [lower, upper] = other.at[1] < site.at[1] ? [other, site] : [site, other];
            throw mapError(site.origin, `${upper.label} lies directly above ${lower.label}; give them one elevation `
              + "to join them, or mark the way that passes over or under bridge: yes or tunnel: yes");
          }
          throw mapError(site.origin, `${site.label} is within 3 cm of ${other.label} but not on it; `
            + "give them the same position to join them");
        }
      }
    }
    const key = cell(x, z);
    const here = grid.get(key);
    if (here) here.push(site);
    else grid.set(key, [site]);
  }
};
