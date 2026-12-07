// Linear-memory Struct-of-Arrays (SoA) layout for the Wasm core.
// Every pointer is 8-byte aligned and validated in u64 before committing layout changes.

import {
  align8_u64,
  ARENA_COUNT,
  ensureMemoryBytes64,
  initArenaTables,
  MAX_MEMORY_BYTES,
  MAX_SLABS,
  MIN_SLAB_BYTES,
  setMemoryError
} from "./arena";

export {
  allocForecastBytes64,
  allocSliceBytes,
  allocSliceBytes64,
  allocTempBytes,
  allocTempBytes64,
  getMemoryError,
  getPoolHighWaterBytes,
  hasMemoryError,
  resetSliceScratch,
  resetTickScratch,
  setMemoryLimitBytes,
  tempMark,
  tempRewind
} from "./arena";

export const ABI_VERSION: i32 = 2;
export const ENV_BYTES: i32 = 64;
export const PASSAGE_BYTES: i32 = 72; // 64-byte Envelope + 8-byte f64 heading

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

let layoutCursor64: u64 = 0;
let layoutOverflow: bool = false;

function allocRegion64(bytes: u64): i32 {
  if (layoutOverflow) return 0;
  const aligned: u64 = align8_u64(bytes);
  if (aligned < bytes || layoutCursor64 > MAX_MEMORY_BYTES - aligned) {
    layoutOverflow = true;
    return 0;
  }
  const ptr: i32 = <i32>layoutCursor64;
  layoutCursor64 += aligned;
  return ptr;
}

export function configureLayout(
  maxBodies: i32,
  slicesPerTick: i32,
  maxPartners: i32,
  maxWaitPairs: i32,
  pathFloatsCap: i32
): i32 {
  if (
    maxBodies <= 0 ||
    slicesPerTick <= 0 ||
    maxPartners <= 0 ||
    maxWaitPairs <= 0 ||
    pathFloatsCap <= 0
  ) {
    setMemoryError();
    return -1;
  }

  layoutOverflow = false;
  layoutCursor64 = align8_u64(<u64>(<u32>__heap_base));

  const m64: u64 = <u64>maxBodies;
  const s64: u64 = <u64>slicesPerTick;
  const b8: u64 = m64 * 8;
  const b4: u64 = m64 * 4;

  const nextPosX = allocRegion64(b8);
  const nextPosY = allocRegion64(b8);
  const nextPosZ = allocRegion64(b8);
  const nextHeading = allocRegion64(b8);
  const nextSizeL = allocRegion64(b8);
  const nextSizeW = allocRegion64(b8);
  const nextSizeH = allocRegion64(b8);
  const nextProgressSteps = allocRegion64(b8);
  const nextTotalSteps = allocRegion64(b8);
  const nextStopAt = allocRegion64(b8);
  const nextYieldPriority = allocRegion64(b8);
  const nextDeadlockRole = allocRegion64(b4);
  const nextDeadlockSqueeze = allocRegion64(b4);
  const nextCanDrive = allocRegion64(b4);
  const nextPathOffset = allocRegion64(b4);
  const nextPathLen = allocRegion64(b4);
  const nextPartnerOffset = allocRegion64(b4);
  const nextPartnerCount = allocRegion64(b4);
  const nextPartnerIds = allocRegion64(<u64>maxPartners * 4);

  const nextOutPosX = allocRegion64(b8);
  const nextOutPosY = allocRegion64(b8);
  const nextOutPosZ = allocRegion64(b8);
  const nextOutHeading = allocRegion64(b8);
  const nextOutProgressSteps = allocRegion64(b8);
  const nextOutWaiting = allocRegion64(b4);
  const nextOutMoved = allocRegion64(b4);
  const nextOutTrail = allocRegion64(m64 * s64 * 32);
  const nextOutSliceSteps = allocRegion64(m64 * s64 * 8);
  const nextOutWaitPairs = allocRegion64(<u64>maxWaitPairs * 8);
  const nextOutNextOverlapPairs = allocRegion64(<u64>maxWaitPairs * 8);

  const nextBodyFootprint = allocRegion64(m64 * <u64>ENV_BYTES);
  const nextBodyFootprintPoly = allocRegion64(m64 * 64);
  const nextOccEnv = allocRegion64(b4);
  const nextOccEnvCount = allocRegion64(b4);
  const nextHeld = allocRegion64(m64);
  const nextForecastStep = allocRegion64(b8);
  const nextForecastSeg = allocRegion64(b4);
  const nextForecastSegCount = allocRegion64(b4);
  const nextForecastNext = allocRegion64(b4);
  const nextForecastNextCount = allocRegion64(b4);

  const slabTableBytes: u64 = <u64>(ARENA_COUNT * MAX_SLABS) * 4;
  const nextSlabPtrs = allocRegion64(slabTableBytes);
  const nextSlabCaps = allocRegion64(slabTableBytes);
  const nextArenaMeta = allocRegion64(<u64>ARENA_COUNT * 24);

  const nextPathArenaBase = allocRegion64(<u64>pathFloatsCap * 8);
  const nextPoolBase64: u64 = layoutCursor64;

  if (layoutOverflow || nextPoolBase64 > MAX_MEMORY_BYTES - MIN_SLAB_BYTES) {
    setMemoryError();
    return -1;
  }
  if (!ensureMemoryBytes64(nextPoolBase64 + MIN_SLAB_BYTES)) {
    setMemoryError();
    return -1;
  }

  capBodies = maxBodies;
  capSlices = slicesPerTick;
  capPartners = maxPartners;
  capWaitPairs = maxWaitPairs;
  capPathFloats = pathFloatsCap;

  posXPtr = nextPosX;
  posYPtr = nextPosY;
  posZPtr = nextPosZ;
  headingPtr = nextHeading;
  sizeLPtr = nextSizeL;
  sizeWPtr = nextSizeW;
  sizeHPtr = nextSizeH;
  progressStepsPtr = nextProgressSteps;
  totalStepsPtr = nextTotalSteps;
  stopAtPtr = nextStopAt;
  yieldPriorityPtr = nextYieldPriority;
  deadlockRolePtr = nextDeadlockRole;
  deadlockSqueezePtr = nextDeadlockSqueeze;
  canDrivePtr = nextCanDrive;
  pathOffsetPtr = nextPathOffset;
  pathLenPtr = nextPathLen;
  partnerOffsetPtr = nextPartnerOffset;
  partnerCountPtr = nextPartnerCount;
  partnerIdsPtr = nextPartnerIds;

  outPosXPtr = nextOutPosX;
  outPosYPtr = nextOutPosY;
  outPosZPtr = nextOutPosZ;
  outHeadingPtr = nextOutHeading;
  outProgressStepsPtr = nextOutProgressSteps;
  outWaitingPtr = nextOutWaiting;
  outMovedPtr = nextOutMoved;
  outTrailPtr = nextOutTrail;
  outSliceStepsPtr = nextOutSliceSteps;
  outWaitPairsPtr = nextOutWaitPairs;
  outNextOverlapPairsPtr = nextOutNextOverlapPairs;

  bodyFootprintPtr = nextBodyFootprint;
  bodyFootprintPolyPtr = nextBodyFootprintPoly;
  occEnvPtr = nextOccEnv;
  occEnvCountPtr = nextOccEnvCount;
  heldPtr = nextHeld;
  forecastStepPtr = nextForecastStep;
  forecastSegPtr = nextForecastSeg;
  forecastSegCountPtr = nextForecastSegCount;
  forecastNextPtr = nextForecastNext;
  forecastNextCountPtr = nextForecastNextCount;

  pathArenaBase = nextPathArenaBase;
  pathArenaUsedFloats = 0;
  initArenaTables(nextSlabPtrs, nextSlabCaps, nextArenaMeta, nextPoolBase64);

  layoutGeneration += 1;
  return layoutGeneration;
}

export function resetPathArena(): void {
  pathArenaUsedFloats = 0;
}

export function allocPathStations(stationCount: i32): i32 {
  if (stationCount <= 0) return -1;
  const floats64: u64 = <u64>stationCount * 5;
  const used64: u64 = <u64>pathArenaUsedFloats;
  if (used64 + floats64 > <u64>capPathFloats) return -1;
  const offset: i32 = pathArenaUsedFloats;
  pathArenaUsedFloats = <i32>(used64 + floats64);
  return offset;
}
