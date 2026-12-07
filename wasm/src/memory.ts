// Linear-memory Struct-of-Arrays (SoA) layout and bump arenas for the Wasm core.
// Zero Wasm GC / allocator overhead: every pointer is 8-byte aligned and grown on demand.

export const ABI_VERSION: i32 = 1;
export const ENV_BYTES: i32 = 64;
export const PASSAGE_BYTES: i32 = 72; // 64-byte Envelope + 8-byte f64 heading

const PAGE_BYTES: i32 = 65536;

export let capBodies: i32 = 0;
export let capSlices: i32 = 0;
export let capPartners: i32 = 0;
export let capWaitPairs: i32 = 0;
export let capPathFloats: i32 = 0;
export let layoutGeneration: i32 = 0;

// Body Input SoA pointers
export let posXPtr: i32 = 0;
export let posYPtr: i32 = 0;
export let posZPtr: i32 = 0;
export let headingPtr: i32 = 0;
export let sizeLPtr: i32 = 0;
export let sizeWPtr: i32 = 0;
export let sizeHPtr: i32 = 0;
export let progressStepsPtr: i32 = 0;
export let totalStepsPtr: i32 = 0;
export let stopAtPtr: i32 = 0;
export let yieldPriorityPtr: i32 = 0;
export let deadlockRolePtr: i32 = 0;
export let deadlockSqueezePtr: i32 = 0;
export let canDrivePtr: i32 = 0;
export let pathOffsetPtr: i32 = 0;
export let pathLenPtr: i32 = 0;
export let partnerOffsetPtr: i32 = 0;
export let partnerCountPtr: i32 = 0;
export let partnerIdsPtr: i32 = 0;

// Body Output SoA pointers
export let outPosXPtr: i32 = 0;
export let outPosYPtr: i32 = 0;
export let outPosZPtr: i32 = 0;
export let outHeadingPtr: i32 = 0;
export let outProgressStepsPtr: i32 = 0;
export let outWaitingPtr: i32 = 0;
export let outMovedPtr: i32 = 0;
export let outTrailPtr: i32 = 0;
export let outSliceStepsPtr: i32 = 0;
export let outWaitPairsPtr: i32 = 0;
export let outNextOverlapPairsPtr: i32 = 0;

// Internal working tables (reused every tick)
export let bodyFootprintPtr: i32 = 0;
export let bodyFootprintPolyPtr: i32 = 0;
export let occEnvPtr: i32 = 0;
export let occEnvCountPtr: i32 = 0;
export let heldPtr: i32 = 0;
export let forecastStepPtr: i32 = 0;
export let forecastSegPtr: i32 = 0;
export let forecastSegCountPtr: i32 = 0;
export let forecastNextPtr: i32 = 0;
export let forecastNextCountPtr: i32 = 0;

// Persistent Path Arena
export let pathArenaBase: i32 = 0;
export let pathArenaUsedFloats: i32 = 0;

// Two-zone per-tick scratch memory:
// - sliceArena resets every slice (48x per tick)
// - forecastArena resets every tick and grows linear memory dynamically if needed
let sliceArenaBase: i32 = 0;
let sliceArenaEnd: i32 = 0;
let sliceArenaCursor: i32 = 0;
let forecastArenaBase: i32 = 0;
let forecastArenaCursor: i32 = 0;

@inline
function align8(n: i32): i32 {
  return (n + 7) & ~7;
}

export function ensureMemoryBytes(requiredEnd: i32): bool {
  const currentBytes: i32 = memory.size() * PAGE_BYTES;
  if (requiredEnd <= currentBytes) return true;
  const neededBytes: i32 = requiredEnd - currentBytes;
  const pages: i32 = (neededBytes + PAGE_BYTES - 1) / PAGE_BYTES;
  return memory.grow(pages) >= 0;
}

let layoutCursor: i32 = 0;

@inline
function allocRegion(bytes: i32): i32 {
  const ptr: i32 = layoutCursor;
  layoutCursor = align8(layoutCursor + bytes);
  return ptr;
}

export function configureLayout(
  maxBodies: i32,
  slicesPerTick: i32,
  maxPartners: i32,
  maxWaitPairs: i32,
  pathFloatsCap: i32
): i32 {
  capBodies = maxBodies;
  capSlices = slicesPerTick;
  capPartners = maxPartners;
  capWaitPairs = maxWaitPairs;
  capPathFloats = pathFloatsCap;

  layoutCursor = align8(<i32>__heap_base);

  const b8: i32 = maxBodies * 8;
  const b4: i32 = maxBodies * 4;

  posXPtr = allocRegion(b8);
  posYPtr = allocRegion(b8);
  posZPtr = allocRegion(b8);
  headingPtr = allocRegion(b8);
  sizeLPtr = allocRegion(b8);
  sizeWPtr = allocRegion(b8);
  sizeHPtr = allocRegion(b8);
  progressStepsPtr = allocRegion(b8);
  totalStepsPtr = allocRegion(b8);
  stopAtPtr = allocRegion(b8);
  yieldPriorityPtr = allocRegion(b8);
  deadlockRolePtr = allocRegion(b4);
  deadlockSqueezePtr = allocRegion(b4);
  canDrivePtr = allocRegion(b4);
  pathOffsetPtr = allocRegion(b4);
  pathLenPtr = allocRegion(b4);
  partnerOffsetPtr = allocRegion(b4);
  partnerCountPtr = allocRegion(b4);
  partnerIdsPtr = allocRegion(maxPartners * 4);

  outPosXPtr = allocRegion(b8);
  outPosYPtr = allocRegion(b8);
  outPosZPtr = allocRegion(b8);
  outHeadingPtr = allocRegion(b8);
  outProgressStepsPtr = allocRegion(b8);
  outWaitingPtr = allocRegion(b4);
  outMovedPtr = allocRegion(b4);
  outTrailPtr = allocRegion(maxBodies * slicesPerTick * 4 * 8);
  outSliceStepsPtr = allocRegion(maxBodies * slicesPerTick * 8);
  outWaitPairsPtr = allocRegion(maxWaitPairs * 2 * 4);
  outNextOverlapPairsPtr = allocRegion(maxWaitPairs * 2 * 4);

  bodyFootprintPtr = allocRegion(maxBodies * ENV_BYTES);
  bodyFootprintPolyPtr = allocRegion(maxBodies * 4 * 16);
  occEnvPtr = allocRegion(b4);
  occEnvCountPtr = allocRegion(b4);
  heldPtr = allocRegion(maxBodies);
  forecastStepPtr = allocRegion(b8);
  forecastSegPtr = allocRegion(b4);
  forecastSegCountPtr = allocRegion(b4);
  forecastNextPtr = allocRegion(b4);
  forecastNextCountPtr = allocRegion(b4);

  pathArenaBase = allocRegion(pathFloatsCap * 8);
  pathArenaUsedFloats = 0;

  const sliceBytes: i32 = maxBodies * 4096 > 1048576 ? maxBodies * 4096 : 1048576;
  sliceArenaBase = allocRegion(sliceBytes);
  sliceArenaEnd = layoutCursor;
  sliceArenaCursor = sliceArenaBase;

  forecastArenaBase = layoutCursor;
  forecastArenaCursor = forecastArenaBase;

  if (!ensureMemoryBytes(forecastArenaBase + 1048576)) return -1;
  layoutGeneration += 1;
  return layoutGeneration;
}

export function resetPathArena(): void {
  pathArenaUsedFloats = 0;
}

export function allocPathStations(stationCount: i32): i32 {
  const floats: i32 = stationCount * 5;
  if (pathArenaUsedFloats + floats > capPathFloats) return -1;
  const offset: i32 = pathArenaUsedFloats;
  pathArenaUsedFloats += floats;
  return offset;
}

@inline
export function resetTickScratch(): void {
  sliceArenaCursor = sliceArenaBase;
  forecastArenaCursor = forecastArenaBase;
}

@inline
export function resetSliceScratch(): void {
  sliceArenaCursor = sliceArenaBase;
}

@inline
export function sliceMark(): i32 {
  return sliceArenaCursor;
}

@inline
export function sliceRewind(mark: i32): void {
  sliceArenaCursor = mark;
}

@inline
export function allocForecastBytes(bytes: i32): i32 {
  const ptr: i32 = forecastArenaCursor;
  const next: i32 = align8(ptr + bytes);
  if (!ensureMemoryBytes(next)) unreachable();
  forecastArenaCursor = next;
  return ptr;
}

@inline
export function allocSliceBytes(bytes: i32): i32 {
  const ptr: i32 = sliceArenaCursor;
  const next: i32 = align8(ptr + bytes);
  if (next <= sliceArenaEnd) {
    sliceArenaCursor = next;
    return ptr;
  }
  return allocForecastBytes(bytes);
}
