// Language-agnostic scalar C-style ABI exports for Simfile's Wasm simulation core.

import { stepBodies } from "./clearance";
import { computeDeadlockEdges, getLastNextOverlapCount, getLastYieldWaitCount } from "./forecast";
import { angleDiff, cosF64, hypot2, hypot3, sinF64 } from "./math";
import {
  ABI_VERSION,
  allocPathStations,
  canDrivePtr,
  configureLayout,
  deadlockRolePtr,
  deadlockSqueezePtr,
  getMemoryError,
  getPoolHighWaterBytes,
  headingPtr,
  outHeadingPtr,
  outMovedPtr,
  outNextOverlapPairsPtr,
  outPosXPtr,
  outPosYPtr,
  outPosZPtr,
  outProgressStepsPtr,
  outSliceStepsPtr,
  outTrailPtr,
  outWaitingPtr,
  outWaitPairsPtr,
  partnerCountPtr,
  partnerIdsPtr,
  partnerOffsetPtr,
  pathArenaBase,
  pathLenPtr,
  pathOffsetPtr,
  posXPtr,
  posYPtr,
  posZPtr,
  progressStepsPtr,
  resetPathArena,
  setMemoryLimitBytes,
  sizeHPtr,
  sizeLPtr,
  sizeWPtr,
  stopAtPtr,
  totalStepsPtr,
  yieldPriorityPtr
} from "./memory";

export function abiVersion(): i32 { return ABI_VERSION; }

export function configure(
  maxBodies: i32,
  slicesPerTick: i32,
  maxPartners: i32,
  maxWaitPairs: i32,
  pathFloatsCap: i32
): i32 {
  return configureLayout(maxBodies, slicesPerTick, maxPartners, maxWaitPairs, pathFloatsCap);
}

export function resetPaths(): void { resetPathArena(); }
export function allocPath(stationCount: i32): i32 { return allocPathStations(stationCount); }
export function memoryErrorCode(): i32 { return getMemoryError(); }
export function setMemoryLimit(limitBytes: i32): void { setMemoryLimitBytes(limitBytes); }
export function poolHighWaterBytes(): i32 { return getPoolHighWaterBytes(); }

// Input buffer byte offsets
export function getPosXPtr(): i32 { return posXPtr; }
export function getPosYPtr(): i32 { return posYPtr; }
export function getPosZPtr(): i32 { return posZPtr; }
export function getHeadingPtr(): i32 { return headingPtr; }
export function getSizeLPtr(): i32 { return sizeLPtr; }
export function getSizeWPtr(): i32 { return sizeWPtr; }
export function getSizeHPtr(): i32 { return sizeHPtr; }
export function getProgressStepsPtr(): i32 { return progressStepsPtr; }
export function getTotalStepsPtr(): i32 { return totalStepsPtr; }
export function getStopAtPtr(): i32 { return stopAtPtr; }
export function getYieldPriorityPtr(): i32 { return yieldPriorityPtr; }
export function getDeadlockRolePtr(): i32 { return deadlockRolePtr; }
export function getDeadlockSqueezePtr(): i32 { return deadlockSqueezePtr; }
export function getCanDrivePtr(): i32 { return canDrivePtr; }
export function getPathOffsetPtr(): i32 { return pathOffsetPtr; }
export function getPathLenPtr(): i32 { return pathLenPtr; }
export function getPartnerOffsetPtr(): i32 { return partnerOffsetPtr; }
export function getPartnerCountPtr(): i32 { return partnerCountPtr; }
export function getPartnerIdsPtr(): i32 { return partnerIdsPtr; }
export function getPathArenaPtr(): i32 { return pathArenaBase; }

// Output buffer byte offsets
export function getOutPosXPtr(): i32 { return outPosXPtr; }
export function getOutPosYPtr(): i32 { return outPosYPtr; }
export function getOutPosZPtr(): i32 { return outPosZPtr; }
export function getOutHeadingPtr(): i32 { return outHeadingPtr; }
export function getOutProgressStepsPtr(): i32 { return outProgressStepsPtr; }
export function getOutWaitingPtr(): i32 { return outWaitingPtr; }
export function getOutMovedPtr(): i32 { return outMovedPtr; }
export function getOutTrailPtr(): i32 { return outTrailPtr; }
export function getOutSliceStepsPtr(): i32 { return outSliceStepsPtr; }
export function getOutWaitPairsPtr(): i32 { return outWaitPairsPtr; }
export function getOutNextOverlapPairsPtr(): i32 { return outNextOverlapPairsPtr; }

// Simulation entrypoints
export function computeDeadlockWaitGraph(totalCount: i32, activeCount: i32): i32 {
  return computeDeadlockEdges(totalCount, activeCount);
}
export function getYieldWaitCount(): i32 { return getLastYieldWaitCount(); }
export function getNextOverlapCount(): i32 { return getLastNextOverlapCount(); }
export function stepClearanceBodies(totalCount: i32, activeCount: i32, slicesPerTick: i32): i32 {
  return stepBodies(totalCount, activeCount, slicesPerTick);
}

// Determinism probe exports for unit tests
export function probeAngle(a: f64, b: f64): f64 { return angleDiff(a, b); }
export function probeCos(x: f64): f64 { return cosF64(x); }
export function probeSin(x: f64): f64 { return sinF64(x); }
export function probeHypot2(a: f64, b: f64): f64 { return hypot2(a, b); }
export function probeHypot3(a: f64, b: f64, c: f64): f64 { return hypot3(a, b, c); }
