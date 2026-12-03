// Fast, portable, deterministic PRNG hash seeded by (tick, actorId, salt).
// Uses only 32-bit integer arithmetic so Node and browser builds match bit-for-bit.
export function seededHash(tick: number, actorId: string, salt = 0): number {
  let h = (2166136261 ^ (tick | 0)) >>> 0;
  h = Math.imul(h ^ (salt | 0), 16777619) >>> 0;
  for (let i = 0; i < actorId.length; i++) {
    h = Math.imul(h ^ actorId.charCodeAt(i), 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function seededUnit(tick: number, actorId: string, salt = 0): number {
  return seededHash(tick, actorId, salt) / 0x100000000;
}
