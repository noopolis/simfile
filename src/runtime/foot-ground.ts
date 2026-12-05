import type { BodyPose, ClearanceCourse } from "../schema/movement.js";

// Walkable ground is what the navigation graph lets people walk: the centre line and
// passing lanes of every walking course joined so far, and every declared standing spot. A yielding
// walker may only step to points on this ground, never into open space off a deck,
// a stair or a sidewalk.
export class WalkableGround {
  private readonly cells = new Map<string, [BodyPose, BodyPose][]>();
  private readonly seen = new Set<string>();
  private readonly spots: BodyPose[] = [];

  constructor(private readonly unit = 2) {}

  private key(x: number, z: number): string {
    return Math.floor(x / this.unit) + "/" + Math.floor(z / this.unit);
  }

  addSpot(at: BodyPose): void {
    const id = at.slice(0, 3).map((n) => Math.round(n * 1e4)).join("/");
    if (this.seen.has("p" + id)) return;
    this.seen.add("p" + id);
    this.spots.push(at);
  }

  addCourse(course: ClearanceCourse): void {
    const ids = course.map(([, x, y, z]) => Math.round(x * 1e4) + "/" + Math.round(y * 1e4) + "/" + Math.round(z * 1e4));
    for (let i = 1; i < course.length; i++) {
      const a: BodyPose = [course[i - 1][1], course[i - 1][2], course[i - 1][3], course[i - 1][4]],
        b: BodyPose = [course[i][1], course[i][2], course[i][3], course[i][4]];
      if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 1e-6) continue;
      const id = ids[i - 1] < ids[i] ? ids[i - 1] + "|" + ids[i] : ids[i] + "|" + ids[i - 1];
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      const x0 = Math.floor(Math.min(a[0], b[0]) / this.unit), x1 = Math.floor(Math.max(a[0], b[0]) / this.unit);
      const z0 = Math.floor(Math.min(a[2], b[2]) / this.unit), z1 = Math.floor(Math.max(a[2], b[2]) / this.unit);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 400) continue;
      for (let x = x0; x <= x1; x++)
        for (let z = z0; z <= z1; z++) {
          const cell = this.cells.get(x + "/" + z);
          if (cell) cell.push([a, b]);
          else this.cells.set(x + "/" + z, [[a, b]]);
        }
    }
  }

  // Points on walkable ground within reach, nearest first, in a stable order.
  near(at: BodyPose, reach: number, spacing: number): BodyPose[] {
    const points = new Map<string, { d: number; p: BodyPose }>();
    const add = (p: BodyPose) => {
      const d = Math.hypot(p[0] - at[0], p[2] - at[2]);
      if (d > reach || Math.abs(p[1] - at[1]) > 1.2) return;
      const id = p.slice(0, 3).map((n) => Math.round(n * 1e3)).join("/");
      if (!points.has(id)) points.set(id, { d, p });
    };
    for (const p of this.spots) add(p);
    const x0 = Math.floor((at[0] - reach) / this.unit), x1 = Math.floor((at[0] + reach) / this.unit);
    const z0 = Math.floor((at[2] - reach) / this.unit), z1 = Math.floor((at[2] + reach) / this.unit);
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++)
        for (const [a, b] of this.cells.get(x + "/" + z) ?? []) {
          const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
            count = Math.max(1, Math.ceil(length / spacing));
          for (let k = 0; k <= count; k++) {
            const t = k / count;
            add([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, Math.atan2(b[2] - a[2], b[0] - a[0])]);
          }
        }
    return [...points.entries()]
      .sort(([ia, a], [ib, b]) => a.d - b.d || (ia < ib ? -1 : ia > ib ? 1 : 0))
      .map(([, { p }]) => p);
  }
}
