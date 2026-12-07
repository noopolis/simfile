// Uniform-grid broad phase for the clearance kernel, the counterpart of src/runtime/clearance-grid.ts.
// It only ever drops pairs whose bounds cannot overlap, so the exact checks behind it decide exactly
// as the all-pairs loops did. A grid lives in one arena; its header holds every field below.

import { allocSliceBytes64, allocTempBytes64 } from "./arena";

/** Below this many items an all-pairs loop is cheaper than building a grid. */
export const GRID_MIN_ITEMS: i32 = 24;
/** Box stride: minX, maxX, minZ, maxZ, minY, maxY as f64. */
export const BOX_BYTES: i32 = 48;
const MAX_ITEM_CELLS: f64 = 256.0;
const MAX_GRID_CELLS: f64 = 65536.0;
const HEADER_BYTES: i32 = 88;

// Header: +0 minX, +8 minZ, +16 cell (f64); +24 nx, +28 nz, +32 head, +36 next, +40 item, +44 cap,
// +48 used, +52 wild, +56 wildCap, +60 wildUsed, +64 all, +68 stamp, +72 epoch, +76 count (i32).

@inline
function alloc(slice: bool, bytes: u64): i32 {
  return slice ? allocSliceBytes64(bytes) : allocTempBytes64(bytes);
}

/** Writes the bounds of `count` envelopes `stride` bytes apart; NaN in any bound carries through. */
export function writeEnvelopesBox(envPtr: i32, count: i32, stride: i32, boxPtr: i32): void {
  let minX: f64 = Infinity, maxX: f64 = -Infinity, minZ: f64 = Infinity, maxZ: f64 = -Infinity;
  let minY: f64 = Infinity, maxY: f64 = -Infinity;
  for (let k: i32 = 0; k < count; k++) {
    const e: i32 = envPtr + k * stride;
    minX = Math.min(minX, load<f64>(e + 16)); maxX = Math.max(maxX, load<f64>(e + 24));
    minY = Math.min(minY, load<f64>(e + 32)); maxY = Math.max(maxY, load<f64>(e + 40));
    minZ = Math.min(minZ, load<f64>(e + 48)); maxZ = Math.max(maxZ, load<f64>(e + 56));
  }
  store<f64>(boxPtr, minX); store<f64>(boxPtr + 8, maxX);
  store<f64>(boxPtr + 16, minZ); store<f64>(boxPtr + 24, maxZ);
  store<f64>(boxPtr + 32, minY); store<f64>(boxPtr + 40, maxY);
}

/** The strict bounds test `envelopesOverlap` starts with; NaN bounds never separate. */
@inline
export function boxesMayOverlap(a: i32, b: i32): bool {
  return !(
    load<f64>(a + 8) <= load<f64>(b) || load<f64>(b + 8) <= load<f64>(a) ||
    load<f64>(a + 24) <= load<f64>(b + 16) || load<f64>(b + 24) <= load<f64>(a + 16) ||
    load<f64>(a + 40) <= load<f64>(b + 32) || load<f64>(b + 40) <= load<f64>(a + 32)
  );
}

@inline
function finiteBox(b: i32): bool {
  return isFinite<f64>(load<f64>(b)) && isFinite<f64>(load<f64>(b + 8)) &&
    isFinite<f64>(load<f64>(b + 16)) && isFinite<f64>(load<f64>(b + 24));
}

@inline
function cellOf(v: f64, origin: f64, cell: f64, n: i32): i32 {
  const c: f64 = Math.floor((v - origin) / cell);
  return c <= 0.0 ? 0 : c >= <f64>(n - 1) ? n - 1 : <i32>c;
}

/**
 * Builds a grid over the boxes of the `count` items whose `present` byte is set (all when `present` is 0),
 * cells twice their mean footprint, with room for `extra` more cell entries. Returns the header, or -1.
 */
export function gridBuild(boxesPtr: i32, present: i32, count: i32, extra: i32, slice: bool): i32 {
  let sum: f64 = 0.0, n: i32 = 0;
  let minX: f64 = Infinity, maxX: f64 = -Infinity, minZ: f64 = Infinity, maxZ: f64 = -Infinity;
  for (let i: i32 = 0; i < count; i++) {
    if (present !== 0 && load<u8>(present + i) === 0) continue;
    const b: i32 = boxesPtr + i * BOX_BYTES;
    if (!finiteBox(b)) continue;
    const dx: f64 = load<f64>(b + 8) - load<f64>(b), dz: f64 = load<f64>(b + 24) - load<f64>(b + 16);
    sum += dx > dz ? dx : dz;
    n++;
    if (load<f64>(b) < minX) minX = load<f64>(b);
    if (load<f64>(b + 8) > maxX) maxX = load<f64>(b + 8);
    if (load<f64>(b + 16) < minZ) minZ = load<f64>(b + 16);
    if (load<f64>(b + 24) > maxZ) maxZ = load<f64>(b + 24);
  }
  const mean: f64 = n > 0 ? sum / <f64>n : 0.0;
  let cell: f64 = mean > 0.0 && isFinite<f64>(mean) ? 2.0 * mean : 1.0;
  if (n === 0) { minX = 0.0; maxX = 0.0; minZ = 0.0; maxZ = 0.0; }
  while ((Math.floor((maxX - minX) / cell) + 1.0) * (Math.floor((maxZ - minZ) / cell) + 1.0) > MAX_GRID_CELLS) cell *= 2.0;
  const nx: i32 = <i32>Math.floor((maxX - minX) / cell) + 1, nz: i32 = <i32>Math.floor((maxZ - minZ) / cell) + 1;

  const header: i32 = alloc(slice, <u64>HEADER_BYTES);
  const head: i32 = alloc(slice, <u64>(nx * nz) * 4);
  const stamp: i32 = alloc(slice, <u64>count * 4 + 4);
  const wild: i32 = alloc(slice, <u64>count * 8 + 32);
  if (header < 0 || head < 0 || stamp < 0 || wild < 0) return -1;
  store<f64>(header, minX); store<f64>(header + 8, minZ); store<f64>(header + 16, cell);
  store<i32>(header + 24, nx); store<i32>(header + 28, nz); store<i32>(header + 32, head);
  store<i32>(header + 52, wild); store<i32>(header + 56, count * 2 + 8); store<i32>(header + 60, 0);
  store<i32>(header + 64, 0); store<i32>(header + 68, stamp); store<i32>(header + 72, 0); store<i32>(header + 76, count);
  memory.fill(head, 0xFF, <usize>(nx * nz) * 4);
  memory.fill(stamp, 0, <usize>count * 4);

  let cap: i32 = extra;
  for (let i: i32 = 0; i < count; i++) {
    if (present !== 0 && load<u8>(present + i) === 0) continue;
    cap += spanOf(header, boxesPtr + i * BOX_BYTES);
  }
  const next: i32 = alloc(slice, <u64>cap * 4 + 4);
  const item: i32 = alloc(slice, <u64>cap * 4 + 4);
  if (next < 0 || item < 0) return -1;
  store<i32>(header + 36, next); store<i32>(header + 40, item); store<i32>(header + 44, cap); store<i32>(header + 48, 0);
  for (let i: i32 = 0; i < count; i++) {
    if (present !== 0 && load<u8>(present + i) === 0) continue;
    gridInsert(header, i, boxesPtr + i * BOX_BYTES);
  }
  return header;
}

/** Cells a box covers, 0 when it goes on the wild list. */
function spanOf(g: i32, b: i32): i32 {
  if (!finiteBox(b)) return 0;
  const origin: f64 = load<f64>(g), originZ: f64 = load<f64>(g + 8), cell: f64 = load<f64>(g + 16);
  const nx: i32 = load<i32>(g + 24), nz: i32 = load<i32>(g + 28);
  const x0: i32 = cellOf(load<f64>(b), origin, cell, nx), x1: i32 = cellOf(load<f64>(b + 8), origin, cell, nx);
  const z0: i32 = cellOf(load<f64>(b + 16), originZ, cell, nz), z1: i32 = cellOf(load<f64>(b + 24), originZ, cell, nz);
  const span: f64 = <f64>(x1 - x0 + 1) * <f64>(z1 - z0 + 1);
  return span > MAX_ITEM_CELLS ? 0 : <i32>span;
}

/** Files `item` under every cell its box covers; a box past the edge files under the edge cells. */
export function gridInsert(g: i32, item: i32, b: i32): void {
  const span: i32 = spanOf(g, b);
  const used: i32 = load<i32>(g + 48);
  if (span === 0 || used + span > load<i32>(g + 44)) {
    const wildUsed: i32 = load<i32>(g + 60);
    if (wildUsed >= load<i32>(g + 56)) { store<i32>(g + 64, 1); return; }
    store<i32>(load<i32>(g + 52) + wildUsed * 4, item);
    store<i32>(g + 60, wildUsed + 1);
    return;
  }
  const origin: f64 = load<f64>(g), originZ: f64 = load<f64>(g + 8), cell: f64 = load<f64>(g + 16);
  const nx: i32 = load<i32>(g + 24), nz: i32 = load<i32>(g + 28);
  const x0: i32 = cellOf(load<f64>(b), origin, cell, nx), x1: i32 = cellOf(load<f64>(b + 8), origin, cell, nx);
  const z0: i32 = cellOf(load<f64>(b + 16), originZ, cell, nz), z1: i32 = cellOf(load<f64>(b + 24), originZ, cell, nz);
  const head: i32 = load<i32>(g + 32), next: i32 = load<i32>(g + 36), items: i32 = load<i32>(g + 40);
  let e: i32 = used;
  for (let x: i32 = x0; x <= x1; x++) {
    for (let z: i32 = z0; z <= z1; z++) {
      const h: i32 = head + (x * nz + z) * 4;
      store<i32>(items + e * 4, item);
      store<i32>(next + e * 4, load<i32>(h));
      store<i32>(h, e);
      e++;
    }
  }
  store<i32>(g + 48, e);
}

/**
 * Writes each item filed where `b` may reach once into `out` and returns how many, in no set order,
 * or -1 when every item must be visited (a box with no finite bounds, or a grid that overflowed).
 */
export function gridNear(g: i32, b: i32, out: i32): i32 {
  if (load<i32>(g + 64) !== 0 || !finiteBox(b)) return -1;
  const origin: f64 = load<f64>(g), originZ: f64 = load<f64>(g + 8), cell: f64 = load<f64>(g + 16);
  const nx: i32 = load<i32>(g + 24), nz: i32 = load<i32>(g + 28);
  const x0: i32 = cellOf(load<f64>(b), origin, cell, nx), x1: i32 = cellOf(load<f64>(b + 8), origin, cell, nx);
  const z0: i32 = cellOf(load<f64>(b + 16), originZ, cell, nz), z1: i32 = cellOf(load<f64>(b + 24), originZ, cell, nz);
  if (<f64>(x1 - x0 + 1) * <f64>(z1 - z0 + 1) > MAX_ITEM_CELLS * 4.0) return -1;
  const stamp: i32 = load<i32>(g + 68);
  const epoch: i32 = load<i32>(g + 72) + 1;
  store<i32>(g + 72, epoch);
  const head: i32 = load<i32>(g + 32), next: i32 = load<i32>(g + 36), items: i32 = load<i32>(g + 40);
  let n: i32 = 0;
  const wild: i32 = load<i32>(g + 52), wildUsed: i32 = load<i32>(g + 60);
  for (let w: i32 = 0; w < wildUsed; w++) {
    const it: i32 = load<i32>(wild + w * 4);
    if (load<i32>(stamp + it * 4) === epoch) continue;
    store<i32>(stamp + it * 4, epoch);
    store<i32>(out + n * 4, it);
    n++;
  }
  for (let x: i32 = x0; x <= x1; x++) {
    for (let z: i32 = z0; z <= z1; z++) {
      let e: i32 = load<i32>(head + (x * nz + z) * 4);
      while (e >= 0) {
        const it: i32 = load<i32>(items + e * 4);
        if (load<i32>(stamp + it * 4) !== epoch) {
          store<i32>(stamp + it * 4, epoch);
          store<i32>(out + n * 4, it);
          n++;
        }
        e = load<i32>(next + e * 4);
      }
    }
  }
  return n;
}

/** Sorts `n` item indices ascending in place. */
export function sortIndices(ptr: i32, n: i32): void {
  for (let i: i32 = 1; i < n; i++) {
    const v: i32 = load<i32>(ptr + i * 4);
    let j: i32 = i - 1;
    while (j >= 0 && load<i32>(ptr + j * 4) > v) {
      store<i32>(ptr + (j + 1) * 4, load<i32>(ptr + j * 4));
      j--;
    }
    store<i32>(ptr + (j + 1) * 4, v);
  }
}
