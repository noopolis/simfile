import type { BodyPose } from "../schema/movement.js";

interface Sweep {
  diameter: number;
  endDiameter: number;
  owner: object;
  a: BodyPose;
  b: BodyPose;
}
const clamp = (n: number) => Math.max(0, Math.min(1, n));

// Squared distance of two finite segments in XYZ. This also handles stationary feet and stairs above a corridor.
function distance(a: BodyPose, b: BodyPose, c: BodyPose, d: BodyPose): number {
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    uz = b[2] - a[2];
  const vx = d[0] - c[0],
    vy = d[1] - c[1],
    vz = d[2] - c[2];
  const wx = a[0] - c[0],
    wy = a[1] - c[1],
    wz = a[2] - c[2];
  const aa = ux * ux + uy * uy + uz * uz,
    ab = ux * vx + uy * vy + uz * vz,
    bb = vx * vx + vy * vy + vz * vz;
  const aw = ux * wx + uy * wy + uz * wz,
    bw = vx * wx + vy * wy + vz * wz,
    den = aa * bb - ab * ab;
  let s = den > 1e-18 ? clamp((ab * bw - bb * aw) / den) : 0;
  let t = bb > 1e-18 ? (ab * s + bw) / bb : 0;
  if (t <= 0) {
    t = 0;
    s = aa ? clamp(-aw / aa) : 0;
  } else if (t > 1) {
    t = 1;
    s = aa ? clamp((ab - aw) / aa) : 0;
  }
  return (wx + s * ux - t * vx) ** 2 + (wy + s * uy - t * vy) ** 2 + (wz + s * uz - t * vz) ** 2;
}

// Clearance changes continuously between a small interior and the street.
// Minimize squared distance minus squared combined radius over the two finite
// sweeps. A quadratic reaches its minimum on an edge or at its interior vertex.
function touches(a: BodyPose, b: BodyPose, diameter: number, endDiameter: number, other: Sweep): boolean {
  const { a: c, b: d } = other;
  const radius = (diameter + other.diameter) / 2;
  if (diameter === endDiameter && other.diameter === other.endDiameter) return distance(a, b, c, d) < radius * radius * (1 - 1e-9);
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    v = [c[0] - d[0], c[1] - d[1], c[2] - d[2]],
    w = [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const product = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const du = (endDiameter - diameter) / 2,
    dv = (other.endDiameter - other.diameter) / 2;
  const aa = product(u, u) - du * du,
    bb = product(v, v) - dv * dv,
    ab = product(u, v) - du * dv;
  const aw = product(u, w) - du * radius,
    bw = product(v, w) - dv * radius,
    ww = product(w, w) - radius * radius;
  const f = (x: number, y: number) => ww + x * (aa * x + 2 * aw) + y * (bb * y + 2 * bw) + 2 * x * y * ab;
  const edge = (slope: number, curve: number) => (curve > 0 ? clamp(-slope / curve) : slope + curve / 2 < 0 ? 1 : 0);
  const tol = -radius * radius * 1e-9;
  if (f(edge(aw, aa), 0) < tol || f(edge(aw + ab, aa), 1) < tol || f(0, edge(bw, bb)) < tol || f(1, edge(bw + ab, bb)) < tol) return true;
  const determinant = aa * bb - ab * ab;
  if (aa <= 0 || bb <= 0 || determinant <= 1e-18) return false;
  const x = (ab * bw - bb * aw) / determinant,
    y = (ab * aw - aa * bw) / determinant;
  return x > 0 && x < 1 && y > 0 && y < 1 && f(x, y) < tol;
}

// Sparse buckets keep a city tick proportional to nearby walkers. Extremely long authored
// segments still use a bounded scan, independent of their coordinate range. Cells are keyed by
// number and visited in place, so a query allocates nothing.
const COLUMN = 2 ** 26;
const MAX_CELLS = 48;

export class FootSpace {
  private readonly cells = new Map<number, Sweep[]>();
  private readonly all: Sweep[] = [];
  private readonly large: Sweep[] = [];
  private readonly unit: number;
  constructor(
    private readonly spacing: number,
    private readonly fixed?: FootSpace
  ) {
    this.unit = 3 * spacing;
  }

  /** The cell range a sweep padded by `pad` covers, or undefined when it is too large to bucket. */
  private range(a: BodyPose, b: BodyPose, pad: number): [number, number, number, number] | undefined {
    const unit = this.unit;
    const x = Math.floor((Math.min(a[0], b[0]) - pad) / unit),
      xx = Math.floor((Math.max(a[0], b[0]) + pad) / unit);
    const z = Math.floor((Math.min(a[2], b[2]) - pad) / unit),
      zz = Math.floor((Math.max(a[2], b[2]) + pad) / unit);
    if (!Number.isSafeInteger(x * COLUMN) || !Number.isSafeInteger(xx * COLUMN) || Math.abs(z) >= COLUMN / 2 || Math.abs(zz) >= COLUMN / 2
      || (xx - x + 1) * (zz - z + 1) > MAX_CELLS) return;
    return [x, xx, z, zz];
  }

  /** The first sweep in cell order, then large ones, that `hit` accepts. */
  private find(a: BodyPose, b: BodyPose, hit: (sweep: Sweep) => boolean): Sweep | undefined {
    const range = this.range(a, b, this.spacing);
    if (!range) return this.all.find(hit);
    const large = this.large.find(hit);
    if (large) return large;
    const [x, xx, z, zz] = range;
    for (let i = x; i <= xx; i++) for (let j = z; j <= zz; j++) {
      const bucket = this.cells.get(i * COLUMN + j);
      if (!bucket) continue;
      for (const sweep of bucket) if (hit(sweep)) return sweep;
    }
    return undefined;
  }

  blocker(owner: object, a: BodyPose, b: BodyPose, diameter: number, endDiameter = diameter): object | undefined {
    const fixed = this.fixed?.blocker(owner, a, b, diameter, endDiameter);
    if (fixed || !this.all.length) return fixed;
    return this.find(a, b, (s) => s.owner !== owner && touches(a, b, diameter, endDiameter, s))?.owner;
  }

  // A body that steps from one spot to another may move away from a neighbour it already
  // touches, but never into contact or closer to one.
  closer(owner: object, from: BodyPose, to: BodyPose, diameter: number): object | undefined {
    const fixed = this.fixed?.closer(owner, from, to, diameter);
    if (fixed) return fixed;
    return this.find(to, to, (s) => s.owner !== owner && touches(to, to, diameter, diameter, s)
      && distance(to, to, s.a, s.b) < distance(from, from, s.a, s.b) - 1e-12)?.owner;
  }

  free(owner: object, a: BodyPose, b: BodyPose, diameter: number, endDiameter = diameter): boolean {
    return !this.blocker(owner, a, b, diameter, endDiameter);
  }

  occupy(owner: object, a: BodyPose, b: BodyPose, diameter: number, endDiameter = diameter): void {
    const sweep = { owner, a, b, diameter, endDiameter };
    this.all.push(sweep);
    const range = this.range(a, b, 0);
    if (!range) {
      this.large.push(sweep);
      return;
    }
    const [x, xx, z, zz] = range;
    for (let i = x; i <= xx; i++) for (let j = z; j <= zz; j++) {
      const key = i * COLUMN + j;
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(sweep);
      else this.cells.set(key, [sweep]);
    }
  }
}

// The world as a walker nobody can reach this tick meets it: nothing in the way, nothing kept.
export class EmptySpace extends FootSpace {
  constructor() {
    super(1);
  }

  override blocker(): undefined {
    return undefined;
  }

  override closer(): undefined {
    return undefined;
  }

  override occupy(): void {}
}
