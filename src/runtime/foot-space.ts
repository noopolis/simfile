import type { BodyPose } from "../schema/movement.js";

interface Sweep {
  diameter: number;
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

// Sparse buckets keep a city tick proportional to nearby walkers. Extremely long authored
// segments still use a bounded scan, independent of their coordinate range.
export class FootSpace {
  private readonly cells = new Map<string, Sweep[]>();
  private readonly all: Sweep[] = [];
  private readonly large: Sweep[] = [];
  constructor(
    private readonly spacing: number,
    private readonly fixed?: FootSpace
  ) {}

  private keys(a: BodyPose, b: BodyPose, pad: number): string[] | undefined {
    const unit = 3 * this.spacing;
    const x = Math.floor((Math.min(a[0], b[0]) - pad) / unit),
      xx = Math.floor((Math.max(a[0], b[0]) + pad) / unit);
    const z = Math.floor((Math.min(a[2], b[2]) - pad) / unit),
      zz = Math.floor((Math.max(a[2], b[2]) + pad) / unit);
    if (![x, xx, z, zz].every(Number.isSafeInteger) || (xx - x + 1) * (zz - z + 1) > 48) return;
    const keys = [];
    for (let i = x; i <= xx; i++) for (let j = z; j <= zz; j++) keys.push(i + "/" + j);
    return keys;
  }

  blocker(owner: object, a: BodyPose, b: BodyPose, diameter: number): object | undefined {
    const hit = (s: Sweep) => s.owner !== owner && distance(a, b, s.a, s.b) < ((s.diameter + diameter) / 2) ** 2 * (1 - 1e-9);
    const fixed = this.fixed?.blocker(owner, a, b, diameter);
    if (fixed || !this.all.length) return fixed;
    const keys = this.keys(a, b, this.spacing);
    if (!keys) return this.all.find(hit)?.owner;
    const large = this.large.find(hit);
    if (large) return large.owner;
    for (const key of keys) {
      const contact = this.cells.get(key)?.find(hit);
      if (contact) return contact.owner;
    }
  }

  free(owner: object, a: BodyPose, b: BodyPose, diameter: number): boolean {
    return !this.blocker(owner, a, b, diameter);
  }

  occupy(owner: object, a: BodyPose, b: BodyPose, diameter: number): void {
    const sweep = { owner, a, b, diameter };
    this.all.push(sweep);
    const keys = this.keys(a, b, 0);
    if (!keys) {
      this.large.push(sweep);
      return;
    }
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(sweep);
      else this.cells.set(key, [sweep]);
    }
  }
}
