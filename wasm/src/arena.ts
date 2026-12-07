// Disjoint linear-memory slab arenas (forecast, slice, temp) backed by one u64-checked pool.
// Never traps with unreachable(): sets memoryError and returns -1 on overflow or OOM.

export const PAGE_BYTES: u64 = 65536;
// 32767 pages (~2 GiB - 64 KiB): every valid byte offset fits cleanly in positive signed i32.
export const MAX_MEMORY_BYTES: u64 = 0x7FFF0000;
export const MIN_SLAB_BYTES: u64 = 65536;
export const MAX_SLABS: i32 = 64;
export const ARENA_COUNT: i32 = 3;

export const ARENA_FORECAST: i32 = 0;
export const ARENA_SLICE: i32 = 1;
export const ARENA_TEMP: i32 = 2;

let memoryLimitBytes: u64 = MAX_MEMORY_BYTES;
let memoryError: i32 = 0;

let poolBase64: u64 = 0;
let poolCursor64: u64 = 0;
let poolHighWater64: u64 = 0;

// Static table pointers (3 * MAX_SLABS i32 entries each for ptrs/caps; 3 * 6 i32 meta entries)
let slabPtrsBase: i32 = 0;
let slabCapsBase: i32 = 0;
let arenaMetaBase: i32 = 0; // per arena (24 bytes): +0 count, +4 curSlab, +8 curBase, +12 curCap, +16 curOff, +20 lastCap

@inline
export function align8_u64(n: u64): u64 {
  return (n + 7) & ~(<u64>7);
}

@inline
export function hasMemoryError(): bool {
  return memoryError !== 0;
}

export function getMemoryError(): i32 {
  return memoryError;
}

export function setMemoryError(): void {
  memoryError = 1;
}

export function setMemoryLimitBytes(limitBytes: i32): void {
  if (limitBytes <= 0) {
    memoryLimitBytes = MAX_MEMORY_BYTES;
    return;
  }
  const lim: u64 = <u64>limitBytes;
  memoryLimitBytes = lim < MAX_MEMORY_BYTES ? lim : MAX_MEMORY_BYTES;
}

export function getPoolHighWaterBytes(): i32 {
  const used: u64 = poolHighWater64 > poolBase64 ? poolHighWater64 - poolBase64 : 0;
  return used > <u64>0x7FFFFFFF ? 0x7FFFFFFF : <i32>used;
}

export function ensureMemoryBytes64(requiredEnd: u64): bool {
  if (requiredEnd > memoryLimitBytes) return false;
  const currentPages: u64 = <u64>memory.size();
  const currentBytes: u64 = currentPages * PAGE_BYTES;
  if (requiredEnd <= currentBytes) return true;
  const neededBytes: u64 = requiredEnd - currentBytes;
  const pages64: u64 = (neededBytes + PAGE_BYTES - 1) / PAGE_BYTES;
  const maxPages: u64 = memoryLimitBytes / PAGE_BYTES;
  if (currentPages + pages64 > maxPages) return false;
  return memory.grow(<i32>pages64) >= 0;
}

export function initArenaTables(ptrsBase: i32, capsBase: i32, metaBase: i32, poolBase: u64): void {
  slabPtrsBase = ptrsBase;
  slabCapsBase = capsBase;
  arenaMetaBase = metaBase;
  poolBase64 = poolBase;
  resetTickScratch();
}

export function resetTickScratch(): void {
  memoryError = 0;
  poolCursor64 = poolBase64;
  poolHighWater64 = poolBase64;
  for (let a: i32 = 0; a < ARENA_COUNT; a++) {
    const m: i32 = arenaMetaBase + a * 24;
    store<i32>(m, 0);      // slabCount
    store<i32>(m + 4, -1); // curSlab
    store<i32>(m + 8, 0);  // curBase
    store<i32>(m + 12, 0); // curCap
    store<i32>(m + 16, 0); // curOff
    store<i32>(m + 20, 0); // lastCap
  }
}

@inline
function slabSlotOffset(arenaId: i32, slabIdx: i32): i32 {
  return (arenaId * MAX_SLABS + slabIdx) * 4;
}

@inline
export function resetSliceScratch(): void {
  const m: i32 = arenaMetaBase + ARENA_SLICE * 24;
  if (load<i32>(m) > 0) {
    const slot: i32 = slabSlotOffset(ARENA_SLICE, 0);
    store<i32>(m + 4, 0);
    store<i32>(m + 8, load<i32>(slabPtrsBase + slot));
    store<i32>(m + 12, load<i32>(slabCapsBase + slot));
    store<i32>(m + 16, 0);
  } else {
    store<i32>(m + 4, -1);
    store<i32>(m + 8, 0);
    store<i32>(m + 12, 0);
    store<i32>(m + 16, 0);
  }
}

@inline
export function tempMark(): i64 {
  const m: i32 = arenaMetaBase + ARENA_TEMP * 24;
  return ((<i64>load<i32>(m + 4)) << 32) | (<i64>(<u32>load<i32>(m + 16)));
}

@inline
export function tempRewind(mark: i64): void {
  const m: i32 = arenaMetaBase + ARENA_TEMP * 24;
  const slab: i32 = <i32>(mark >> 32);
  const off: i32 = <i32>(mark & 0xFFFFFFFF);
  if (slab < 0) {
    store<i32>(m + 4, -1);
    store<i32>(m + 8, 0);
    store<i32>(m + 12, 0);
    store<i32>(m + 16, 0);
    return;
  }
  const slot: i32 = slabSlotOffset(ARENA_TEMP, slab);
  store<i32>(m + 4, slab);
  store<i32>(m + 8, load<i32>(slabPtrsBase + slot));
  store<i32>(m + 12, load<i32>(slabCapsBase + slot));
  store<i32>(m + 16, off);
}

let lastAllocatedSlabCap: i32 = 0;

function allocPoolSlab(minBytes: u64, lastCap: i32): i32 {
  let cap64: u64 = minBytes > MIN_SLAB_BYTES ? minBytes : MIN_SLAB_BYTES;
  const doubled: u64 = <u64>lastCap * 2;
  if (doubled > cap64) cap64 = doubled;
  cap64 = align8_u64(cap64);
  if (cap64 > memoryLimitBytes || poolCursor64 > memoryLimitBytes - cap64) {
    cap64 = align8_u64(minBytes);
    if (cap64 < minBytes || cap64 > memoryLimitBytes || poolCursor64 > memoryLimitBytes - cap64) {
      memoryError = 1;
      return -1;
    }
  }
  const next: u64 = poolCursor64 + cap64;
  if (!ensureMemoryBytes64(next)) {
    memoryError = 1;
    return -1;
  }
  const base: i32 = <i32>poolCursor64;
  poolCursor64 = next;
  if (poolCursor64 > poolHighWater64) poolHighWater64 = poolCursor64;
  lastAllocatedSlabCap = <i32>cap64;
  return base;
}

function allocArenaBytes64(arenaId: i32, bytes: u64, reuseForward: bool): i32 {
  if (memoryError !== 0) return -1;
  if (bytes === 0) return <i32>poolBase64;
  const aligned: u64 = align8_u64(bytes);
  if (aligned < bytes || aligned > MAX_MEMORY_BYTES) {
    memoryError = 1;
    return -1;
  }
  const m: i32 = arenaMetaBase + arenaId * 24;
  const curSlab: i32 = load<i32>(m + 4);
  const curOff: i32 = load<i32>(m + 16);
  const curCap: i32 = load<i32>(m + 12);
  if (curSlab >= 0 && (<u64>curOff + aligned) <= <u64>curCap) {
    const ptr: i32 = load<i32>(m + 8) + curOff;
    store<i32>(m + 16, curOff + <i32>aligned);
    return ptr;
  }

  const slabCount: i32 = load<i32>(m);
  if (reuseForward) {
    for (let idx: i32 = curSlab + 1; idx < slabCount; idx++) {
      const slot: i32 = slabSlotOffset(arenaId, idx);
      const cap: i32 = load<i32>(slabCapsBase + slot);
      if (<u64>cap >= aligned) {
        const base: i32 = load<i32>(slabPtrsBase + slot);
        store<i32>(m + 4, idx);
        store<i32>(m + 8, base);
        store<i32>(m + 12, cap);
        store<i32>(m + 16, <i32>aligned);
        return base;
      }
    }
  }

  if (slabCount >= MAX_SLABS) {
    memoryError = 1;
    return -1;
  }
  const lastCap: i32 = load<i32>(m + 20);
  const base: i32 = allocPoolSlab(aligned, lastCap);
  if (base < 0) return -1;
  const cap: i32 = lastAllocatedSlabCap;
  const slot: i32 = slabSlotOffset(arenaId, slabCount);
  store<i32>(slabPtrsBase + slot, base);
  store<i32>(slabCapsBase + slot, cap);
  store<i32>(m, slabCount + 1);
  store<i32>(m + 4, slabCount);
  store<i32>(m + 8, base);
  store<i32>(m + 12, cap);
  store<i32>(m + 16, <i32>aligned);
  if (cap > lastCap) store<i32>(m + 20, cap);
  return base;
}

@inline
export function allocForecastBytes64(bytes: u64): i32 {
  return allocArenaBytes64(ARENA_FORECAST, bytes, false);
}

@inline
export function allocSliceBytes64(bytes: u64): i32 {
  return allocArenaBytes64(ARENA_SLICE, bytes, true);
}

@inline
export function allocSliceBytes(bytes: i32): i32 {
  if (bytes < 0) {
    memoryError = 1;
    return -1;
  }
  return allocArenaBytes64(ARENA_SLICE, <u64>bytes, true);
}

@inline
export function allocTempBytes64(bytes: u64): i32 {
  return allocArenaBytes64(ARENA_TEMP, bytes, true);
}

@inline
export function allocTempBytes(bytes: i32): i32 {
  if (bytes < 0) {
    memoryError = 1;
    return -1;
  }
  return allocArenaBytes64(ARENA_TEMP, <u64>bytes, true);
}
