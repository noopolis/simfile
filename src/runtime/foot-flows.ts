import { upperBound } from "../kernel/course.js";
import { sameWay, waiting } from "./foot-jams.js";
import type { FootAccount, Walker } from "./foot-walker.js";

const allLanes = [1, 0, -1, 1.85, -1.85],
  rightLanes = [1, 1.85];

/**
 * The walkers who meet an opposing flow this tick: someone heading the other way within `reach`, mapped to whether
 * they stand clear of the ends of the stretch they walk. A crowd all going one way uses the full width. Within `fade`
 * of a stretch's ends nobody is pulled back into their lane, so walkers merge there instead of queueing in one lane.
 */
export function twoWayWalkers(walkers: readonly Walker[], reach: number, fade: number): Map<FootAccount, boolean> {
  const placed: { token: FootAccount; x: number; z: number; dx: number; dz: number; inner: boolean }[] = [], grid = new Map<number, number[]>();
  const cell = (x: number, z: number) => Math.floor(x / reach) * 1048576 + Math.floor(z / reach);
  for (const w of walkers) {
    if (w.done || !w.at || w.coarse) continue;
    const path = w.trip.path, i = upperBound(path, w.step / w.trip.totalSteps);
    if (i <= 0 || i >= path.length) continue;
    const [, ax, , az] = path[i - 1], [, bx, , bz] = path[i], length = Math.hypot(bx - ax, bz - az);
    if (length < 1e-9) continue;
    const inner = Math.hypot(w.at[0] - ax, w.at[2] - az) > fade && Math.hypot(w.at[0] - bx, w.at[2] - bz) > fade;
    const k = cell(w.at[0], w.at[2]);
    grid.get(k)?.push(placed.length) ?? grid.set(k, [placed.length]);
    placed.push({ token: w.token, x: w.at[0], z: w.at[2], dx: (bx - ax) / length, dz: (bz - az) / length, inner });
  }
  const met = new Map<FootAccount, boolean>();
  for (const p of placed) {
    const cx = Math.floor(p.x / reach), cz = Math.floor(p.z / reach);
    search: for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const q of grid.get((cx + i) * 1048576 + cz + j) ?? []) {
          const o = placed[q]!;
          if (o.dx * p.dx + o.dz * p.dz < -0.7 && Math.hypot(o.x - p.x, o.z - p.z) < reach) {
            met.set(p.token, p.inner);
            break search;
          }
        }
  }
  return met;
}

/**
 * The lanes a blocked walker may try. It queues behind someone waiting on its own right, and where people walk both
 * ways it gets round someone coming the other way on its own right too: never through the oncoming lane. Otherwise
 * it passes on either side.
 */
export function passingLanes(token: FootAccount, contact: object | undefined, twoWay: boolean): number[] {
  if (!contact || !("actor" in contact)) return allLanes;
  const other = contact as FootAccount;
  return waiting(other) || (twoWay && !sameWay(token, other)) ? rightLanes : allLanes;
}
