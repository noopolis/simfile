// Crossing yield resolution and slice-0 deadlock edges matching src/runtime/profile-yield.ts's
// yieldingBodies. A grid over each body's passage bounds hands every body only the later bodies whose
// passages may meet its own, in index order, so the held flags settle exactly as the all-pairs loop did.

import { BOX_BYTES, boxesMayOverlap, GRID_MIN_ITEMS, gridBuild, gridNear, sortIndices, writeEnvelopesBox } from "./broadphase";
import { bodyFootprintAt, computeApproachingBody, hasPartner, initFootprint } from "./forecast";
import { aabbOverlaps, envelopesOverlap, envelopesOverlapAny, satOverlaps } from "./geometry";
import { cosF64, sinF64 } from "./math";
import {
  allocTempBytes64, canDrivePtr, capWaitPairs, deadlockRolePtr, ENV_BYTES, forecastNextCountPtr, forecastNextPtr,
  forecastSegCountPtr, forecastSegPtr, forecastStepPtr, hasMemoryError, headingPtr, heldPtr,
  outNextOverlapPairsPtr, outWaitPairsPtr, PASSAGE_BYTES, posXPtr, posZPtr, resetTickScratch,
  sizeLPtr, sizeWPtr, tempMark, tempRewind, yieldPriorityPtr
} from "./memory";

let lastYieldWaitCount: i32 = 0;
let lastNextOverlapCount: i32 = 0;

export function getLastYieldWaitCount(): i32 {
  return lastYieldWaitCount;
}

export function getLastNextOverlapCount(): i32 {
  return lastNextOverlapCount;
}

@inline
function inLaneAhead(fromIdx: i32, otherIdx: i32): bool {
  const dx: f64 = load<f64>(posXPtr + otherIdx * 8) - load<f64>(posXPtr + fromIdx * 8);
  const dz: f64 = load<f64>(posZPtr + otherIdx * 8) - load<f64>(posZPtr + fromIdx * 8);
  const hFrom: f64 = load<f64>(headingPtr + fromIdx * 8);
  const x: f64 = cosF64(hFrom);
  const z: f64 = sinF64(hFrom);
  const yaw: f64 = load<f64>(headingPtr + otherIdx * 8) - hFrom;
  const across: f64 =
    Math.abs(cosF64(yaw)) * load<f64>(sizeWPtr + otherIdx * 8) +
    Math.abs(sinF64(yaw)) * load<f64>(sizeLPtr + otherIdx * 8);
  return dx * x + dz * z > 0.0 && Math.abs(dz * x - dx * z) < (load<f64>(sizeWPtr + fromIdx * 8) + across) / 2.0;
}

@inline
function pushYieldWait(waiter: i32, blocker: i32): void {
  if (lastYieldWaitCount < capWaitPairs) {
    const p: i32 = outWaitPairsPtr + lastYieldWaitCount * 8;
    store<i32>(p, waiter);
    store<i32>(p + 4, blocker);
    lastYieldWaitCount += 1;
  }
}

function passagesOverlapFootprint(segsPtr: i32, segCount: i32, footPtr: i32): bool {
  for (let i: i32 = 0; i < segCount; i++) {
    if (envelopesOverlap(segsPtr + i * PASSAGE_BYTES, footPtr)) return true;
  }
  return false;
}

function passagesOverlapEnvs(segsPtr: i32, segCount: i32, envsPtr: i32, envCount: i32): bool {
  for (let i: i32 = 0; i < segCount; i++) {
    const pPtr: i32 = segsPtr + i * PASSAGE_BYTES;
    for (let j: i32 = 0; j < envCount; j++) {
      if (envelopesOverlap(pPtr, envsPtr + j * ENV_BYTES)) return true;
    }
  }
  return false;
}

/** One pair of the yield loop; true when body `i` is now held and its loop ends. */
function yieldPair(i: i32, j: i32, recordWaiters: bool): bool {
  if (load<u8>(heldPtr + j) !== 0) return false;
  const bCount: i32 = load<i32>(forecastSegCountPtr + j * 4);
  if (bCount === 0) return false;
  const aCount: i32 = load<i32>(forecastSegCountPtr + i * 4);
  const aSegs: i32 = load<i32>(forecastSegPtr + i * 4);
  const bSegs: i32 = load<i32>(forecastSegPtr + j * 4);

  let crossing: bool = false;
  for (let pi: i32 = 0; pi < aCount && !crossing; pi++) {
    const pPtr: i32 = aSegs + pi * PASSAGE_BYTES;
    const pH: f64 = load<f64>(pPtr + ENV_BYTES);
    for (let qi: i32 = 0; qi < bCount; qi++) {
      const qPtr: i32 = bSegs + qi * PASSAGE_BYTES;
      // Pure boolean conjunction: AABB pre-check avoids ~95% of cos calls identically.
      if (aabbOverlaps(pPtr, qPtr) && cosF64(pH - load<f64>(qPtr + ENV_BYTES)) < 0.92 && satOverlaps(pPtr, qPtr)) {
        crossing = true;
        break;
      }
    }
  }
  if (!crossing) return false;

  if (load<i32>(deadlockRolePtr + i * 4) === 1 && hasPartner(i, j)) {
    store<u8>(heldPtr + j, 1);
    if (recordWaiters) pushYieldWait(j, i);
    return false;
  }
  if (load<i32>(deadlockRolePtr + j * 4) === 1 && hasPartner(j, i)) {
    store<u8>(heldPtr + i, 1);
    if (recordWaiters) pushYieldWait(i, j);
    return true;
  }

  const secondInside: bool = passagesOverlapFootprint(aSegs, aCount, bodyFootprintAt(j));
  const firstInside: bool = passagesOverlapFootprint(bSegs, bCount, bodyFootprintAt(i));
  const firstPrio: f64 = load<f64>(yieldPriorityPtr + i * 8);
  const secondPrio: f64 = load<f64>(yieldPriorityPtr + j * 8);

  if (!secondInside && !firstInside && firstPrio !== secondPrio) {
    if (firstPrio < secondPrio) {
      store<u8>(heldPtr + i, 1);
      if (recordWaiters) pushYieldWait(i, j);
      return true;
    }
    store<u8>(heldPtr + j, 1);
    if (recordWaiters) pushYieldWait(j, i);
    return false;
  }

  if (secondInside && firstInside) {
    const followsSecond: bool = inLaneAhead(i, j);
    const followsFirst: bool = inLaneAhead(j, i);
    if (followsSecond && !followsFirst) {
      store<u8>(heldPtr + i, 1);
      if (recordWaiters) pushYieldWait(i, j);
      return true;
    }
    if (followsFirst && !followsSecond) {
      store<u8>(heldPtr + j, 1);
      if (recordWaiters) pushYieldWait(j, i);
      return false;
    }
  }

  if (secondInside && !firstInside) {
    if (passagesOverlapEnvs(bSegs, bCount, load<i32>(forecastNextPtr + i * 4), load<i32>(forecastNextCountPtr + i * 4))) {
      store<u8>(heldPtr + i, 1);
      if (recordWaiters) pushYieldWait(i, j);
      return true;
    }
  } else if (passagesOverlapEnvs(aSegs, aCount, load<i32>(forecastNextPtr + j * 4), load<i32>(forecastNextCountPtr + j * 4))) {
    store<u8>(heldPtr + j, 1);
    if (recordWaiters) pushYieldWait(j, i);
  }
  return false;
}

export function runYieldingBodies(activeCount: i32, recordWaiters: bool): bool {
  if (recordWaiters) lastYieldWaitCount = 0;
  for (let i: i32 = 0; i < activeCount; i++) store<u8>(heldPtr + i, 0);
  if (activeCount < 2) return true;
  for (let i: i32 = 0; i < activeCount; i++) {
    if (load<i32>(deadlockRolePtr + i * 4) === 2) store<u8>(heldPtr + i, 1);
    if (!computeApproachingBody(i)) return false;
  }

  const mark: i64 = tempMark();
  let grid: i32 = -1, boxes: i32 = 0, present: i32 = 0, found: i32 = 0;
  if (activeCount >= GRID_MIN_ITEMS) {
    boxes = <i32>allocTempBytes64(<u64>activeCount * <u64>BOX_BYTES);
    present = <i32>allocTempBytes64(<u64>activeCount + 8);
    found = <i32>allocTempBytes64(<u64>activeCount * 4 + 4);
    if (boxes < 0 || present < 0 || found < 0) {
      tempRewind(mark);
      return false;
    }
    for (let i: i32 = 0; i < activeCount; i++) {
      const count: i32 = load<i32>(forecastSegCountPtr + i * 4);
      store<u8>(present + i, count > 0 ? 1 : 0);
      if (count > 0) writeEnvelopesBox(load<i32>(forecastSegPtr + i * 4), count, PASSAGE_BYTES, boxes + i * BOX_BYTES);
    }
    grid = gridBuild(boxes, present, activeCount, 0, false);
    if (grid < 0) {
      tempRewind(mark);
      return false;
    }
  }

  for (let i: i32 = 0; i < activeCount; i++) {
    if (load<u8>(heldPtr + i) !== 0) continue;
    if (load<i32>(forecastSegCountPtr + i * 4) === 0) continue;
    const n: i32 = grid < 0 ? -1 : gridNear(grid, boxes + i * BOX_BYTES, found);
    if (n < 0) {
      for (let j: i32 = i + 1; j < activeCount; j++) if (yieldPair(i, j, recordWaiters)) break;
      continue;
    }
    let kept: i32 = 0;
    for (let k: i32 = 0; k < n; k++) {
      const j: i32 = load<i32>(found + k * 4);
      if (j > i && load<u8>(present + j) !== 0 && boxesMayOverlap(boxes + i * BOX_BYTES, boxes + j * BOX_BYTES)) {
        store<i32>(found + kept * 4, j);
        kept++;
      }
    }
    sortIndices(found, kept);
    for (let k: i32 = 0; k < kept; k++) if (yieldPair(i, load<i32>(found + k * 4), recordWaiters)) break;
  }
  tempRewind(mark);
  return !hasMemoryError();
}

export function computeDeadlockEdges(totalCount: i32, activeCount: i32): i32 {
  resetTickScratch();
  lastYieldWaitCount = 0;
  lastNextOverlapCount = 0;

  for (let b: i32 = 0; b < totalCount; b++) {
    if (!initFootprint(b)) return -1;
  }
  for (let i: i32 = 0; i < activeCount; i++) store<f64>(forecastStepPtr + i * 8, -1.0);

  if (!runYieldingBodies(activeCount, true)) return -1;

  for (let u: i32 = 0; u < activeCount; u++) {
    if (load<i32>(canDrivePtr + u * 4) === 0) continue;
    if (!computeApproachingBody(u)) return -1;
    const uNextPtr: i32 = load<i32>(forecastNextPtr + u * 4);
    const uNextCount: i32 = load<i32>(forecastNextCountPtr + u * 4);
    if (uNextCount === 0) continue;
    for (let v: i32 = 0; v < activeCount; v++) {
      if (v === u || load<i32>(canDrivePtr + v * 4) === 0) continue;
      if (envelopesOverlapAny(uNextPtr, uNextCount, bodyFootprintAt(v), 1)) {
        if (lastNextOverlapCount < capWaitPairs) {
          const p: i32 = outNextOverlapPairsPtr + lastNextOverlapCount * 8;
          store<i32>(p, u);
          store<i32>(p + 4, v);
          lastNextOverlapCount += 1;
        }
      }
    }
  }
  return hasMemoryError() ? -1 : lastYieldWaitCount + lastNextOverlapCount;
}
