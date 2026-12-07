// Body lookahead forecasts, crossing yield resolution, and slice-0 deadlock edge
// geometry matching src/runtime/profile-yield.ts.

import { courseHorizon, courseSweep, poseOnCourse } from "./course";
import { aabbOverlaps, envelopesOverlap, envelopesOverlapAny, satOverlaps, writeSweptEnvelope, writeSweptEnvelopes } from "./geometry";
import { cosF64, hypot3, sinF64 } from "./math";
import {
  allocForecastBytes64, allocTempBytes, allocTempBytes64, bodyFootprintPolyPtr, bodyFootprintPtr,
  canDrivePtr, capWaitPairs, deadlockRolePtr, ENV_BYTES, forecastNextCountPtr, forecastNextPtr,
  forecastSegCountPtr, forecastSegPtr, forecastStepPtr, hasMemoryError, headingPtr, heldPtr,
  outNextOverlapPairsPtr, outWaitPairsPtr, partnerCountPtr, partnerIdsPtr, partnerOffsetPtr,
  PASSAGE_BYTES, pathArenaBase, pathLenPtr, pathOffsetPtr, posXPtr, posYPtr, posZPtr,
  progressStepsPtr, resetTickScratch, sizeHPtr, sizeLPtr, sizeWPtr, stopAtPtr,
  tempMark, tempRewind, totalStepsPtr, yieldPriorityPtr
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
export function bodyFootprintAt(idx: i32): i32 {
  return bodyFootprintPtr + idx * ENV_BYTES;
}

@inline
export function bodyFootprintPolyAt(idx: i32): i32 {
  return bodyFootprintPolyPtr + idx * 64;
}

@inline
export function pathPtrOf(idx: i32): i32 {
  return pathArenaBase + load<i32>(pathOffsetPtr + idx * 4) * 8;
}

export function initFootprint(idx: i32): bool {
  const mark: i64 = tempMark();
  const posePtr: i32 = allocTempBytes(32);
  if (posePtr < 0) {
    tempRewind(mark);
    return false;
  }
  store<f64>(posePtr, load<f64>(posXPtr + idx * 8));
  store<f64>(posePtr + 8, load<f64>(posYPtr + idx * 8));
  store<f64>(posePtr + 16, load<f64>(posZPtr + idx * 8));
  store<f64>(posePtr + 24, load<f64>(headingPtr + idx * 8));
  const ok: bool = writeSweptEnvelope(
    load<f64>(sizeLPtr + idx * 8),
    load<f64>(sizeWPtr + idx * 8),
    load<f64>(sizeHPtr + idx * 8),
    posePtr,
    1,
    bodyFootprintAt(idx),
    bodyFootprintPolyAt(idx),
    false
  );
  tempRewind(mark);
  return ok;
}

export function hasPartner(bodyIdx: i32, targetIdx: i32): bool {
  const count: i32 = load<i32>(partnerCountPtr + bodyIdx * 4);
  if (count <= 0) return false;
  const off: i32 = load<i32>(partnerOffsetPtr + bodyIdx * 4);
  for (let k: i32 = 0; k < count; k++) {
    if (load<i32>(partnerIdsPtr + (off + k) * 4) === targetIdx) return true;
  }
  return false;
}

export function computeApproachingBody(idx: i32): bool {
  const progressSteps: f64 = load<f64>(progressStepsPtr + idx * 8);
  if (load<f64>(forecastStepPtr + idx * 8) === progressSteps) return true;

  const totalSteps: f64 = load<f64>(totalStepsPtr + idx * 8);
  const stopRaw: f64 = load<f64>(stopAtPtr + idx * 8);
  const stopLimit: f64 = stopRaw >= 0.0 ? stopRaw : totalSteps;
  const sizeL: f64 = load<f64>(sizeLPtr + idx * 8);
  const sizeW: f64 = load<f64>(sizeWPtr + idx * 8);
  const sizeH: f64 = load<f64>(sizeHPtr + idx * 8);
  const atX: f64 = load<f64>(posXPtr + idx * 8);
  const atY: f64 = load<f64>(posYPtr + idx * 8);
  const atZ: f64 = load<f64>(posZPtr + idx * 8);
  const atH: f64 = load<f64>(headingPtr + idx * 8);
  const pathPtr: i32 = pathPtrOf(idx);
  const pathLen: i32 = load<i32>(pathLenPtr + idx * 4);

  const span: f64 = sizeL > sizeW ? sizeL : sizeW;
  const start: f64 = progressSteps / totalSteps;
  const horizonRaw: f64 = courseHorizon(pathPtr, pathLen, start, atX, atY, atZ, atH, 2.0 * span);
  const stopFrac: f64 = stopLimit / totalSteps;
  const horizon: f64 = stopFrac < horizonRaw ? stopFrac : horizonRaw;
  const ahead: f64 = horizon > start ? Math.ceil(horizon * totalSteps) - progressSteps : 0.0;
  const countRaw: i32 = <i32>Math.ceil(ahead);
  const count: i32 = countRaw > 32 ? 32 : countRaw;

  const segPtr: i32 = count > 0 ? allocForecastBytes64(<u64>count * <u64>PASSAGE_BYTES) : 0;
  if (segPtr < 0) return false;
  let segCount: i32 = 0;

  const mark: i64 = tempMark();
  const sweepBufPtr: i32 = allocTempBytes64((<u64>pathLen + 4) * 32);
  const posesBufPtr: i32 = allocTempBytes64((<u64>pathLen + 40) * 32);
  const endPosePtr: i32 = allocTempBytes(32);
  if (sweepBufPtr < 0 || posesBufPtr < 0 || endPosePtr < 0) {
    tempRewind(mark);
    return false;
  }

  let prevX: f64 = atX;
  let prevY: f64 = atY;
  let prevZ: f64 = atZ;
  let prevH: f64 = atH;
  let prevProgress: f64 = start;
  let section: f64 = 0.0;

  store<f64>(posesBufPtr, atX);
  store<f64>(posesBufPtr + 8, atY);
  store<f64>(posesBufPtr + 16, atZ);
  store<f64>(posesBufPtr + 24, atH);
  let posesLen: i32 = 1;

  for (let i: i32 = 1; i <= count; i++) {
    const rawStep: f64 = progressSteps + Math.ceil(ahead * <f64>i / <f64>count);
    const clampedStep: f64 = stopLimit < rawStep ? stopLimit : rawStep;
    const progress: f64 = clampedStep / totalSteps;
    poseOnCourse(pathPtr, pathLen, progress, endPosePtr);
    const endX: f64 = load<f64>(endPosePtr);
    const endY: f64 = load<f64>(endPosePtr + 8);
    const endZ: f64 = load<f64>(endPosePtr + 16);
    const endH: f64 = load<f64>(endPosePtr + 24);

    const sCount: i32 = courseSweep(
      pathPtr, pathLen, prevProgress, progress,
      prevX, prevY, prevZ, prevH,
      endX, endY, endZ, endH,
      sweepBufPtr
    );
    for (let j: i32 = 1; j < sCount; j++) {
      memory.copy(posesBufPtr + posesLen * 32, sweepBufPtr + j * 32, 32);
      posesLen += 1;
    }
    section += hypot3(endX - prevX, endY - prevY, endZ - prevZ);
    if (section >= span / 2.0 || i === count) {
      const pDst: i32 = segPtr + segCount * PASSAGE_BYTES;
      if (!writeSweptEnvelope(sizeL, sizeW, sizeH, posesBufPtr, posesLen, pDst, 0, true)) {
        tempRewind(mark);
        return false;
      }
      store<f64>(pDst + ENV_BYTES, endH);
      segCount += 1;
      store<f64>(posesBufPtr, endX);
      store<f64>(posesBufPtr + 8, endY);
      store<f64>(posesBufPtr + 16, endZ);
      store<f64>(posesBufPtr + 24, endH);
      posesLen = 1;
      section = 0.0;
    }
    prevX = endX;
    prevY = endY;
    prevZ = endZ;
    prevH = endH;
    prevProgress = progress;
  }

  let nextPtr: i32 = 0;
  let nextCount: i32 = 0;
  if (segCount > 0) {
    const nextStepRaw: f64 = progressSteps + 1.0;
    const nextStep: f64 = stopLimit < nextStepRaw ? stopLimit : nextStepRaw;
    const nextEnd: f64 = nextStep / totalSteps;
    poseOnCourse(pathPtr, pathLen, nextEnd, endPosePtr);
    const nSweep: i32 = courseSweep(
      pathPtr, pathLen, start, nextEnd,
      atX, atY, atZ, atH,
      load<f64>(endPosePtr), load<f64>(endPosePtr + 8), load<f64>(endPosePtr + 16), load<f64>(endPosePtr + 24),
      sweepBufPtr
    );
    nextPtr = writeSweptEnvelopes(sizeL, sizeW, sizeH, sweepBufPtr, nSweep, true);
    if (nextPtr < 0) {
      tempRewind(mark);
      return false;
    }
    nextCount = nSweep <= 2 ? 1 : nSweep - 1;
  }

  tempRewind(mark);

  store<f64>(forecastStepPtr + idx * 8, progressSteps);
  store<i32>(forecastSegPtr + idx * 4, segPtr);
  store<i32>(forecastSegCountPtr + idx * 4, segCount);
  store<i32>(forecastNextPtr + idx * 4, nextPtr);
  store<i32>(forecastNextCountPtr + idx * 4, nextCount);
  return true;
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

export function runYieldingBodies(activeCount: i32, recordWaiters: bool): bool {
  if (recordWaiters) lastYieldWaitCount = 0;
  for (let i: i32 = 0; i < activeCount; i++) store<u8>(heldPtr + i, 0);
  if (activeCount < 2) return true;
  for (let i: i32 = 0; i < activeCount; i++) {
    if (load<i32>(deadlockRolePtr + i * 4) === 2) store<u8>(heldPtr + i, 1);
    if (!computeApproachingBody(i)) return false;
  }
  for (let i: i32 = 0; i < activeCount; i++) {
    if (load<u8>(heldPtr + i) !== 0) continue;
    const aCount: i32 = load<i32>(forecastSegCountPtr + i * 4);
    if (aCount === 0) continue;
    const aSegs: i32 = load<i32>(forecastSegPtr + i * 4);
    const firstRole: i32 = load<i32>(deadlockRolePtr + i * 4);
    const firstPrio: f64 = load<f64>(yieldPriorityPtr + i * 8);
    const firstFoot: i32 = bodyFootprintAt(i);

    for (let j: i32 = i + 1; j < activeCount; j++) {
      if (load<u8>(heldPtr + j) !== 0) continue;
      const bCount: i32 = load<i32>(forecastSegCountPtr + j * 4);
      if (bCount === 0) continue;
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
      if (!crossing) continue;

      if (firstRole === 1 && hasPartner(i, j)) {
        store<u8>(heldPtr + j, 1);
        if (recordWaiters) pushYieldWait(j, i);
        continue;
      }
      const secondRole: i32 = load<i32>(deadlockRolePtr + j * 4);
      if (secondRole === 1 && hasPartner(j, i)) {
        store<u8>(heldPtr + i, 1);
        if (recordWaiters) pushYieldWait(i, j);
        break;
      }

      const secondInside: bool = passagesOverlapFootprint(aSegs, aCount, bodyFootprintAt(j));
      const firstInside: bool = passagesOverlapFootprint(bSegs, bCount, firstFoot);
      const secondPrio: f64 = load<f64>(yieldPriorityPtr + j * 8);

      if (!secondInside && !firstInside && firstPrio !== secondPrio) {
        if (firstPrio < secondPrio) {
          store<u8>(heldPtr + i, 1);
          if (recordWaiters) pushYieldWait(i, j);
          break;
        }
        store<u8>(heldPtr + j, 1);
        if (recordWaiters) pushYieldWait(j, i);
        continue;
      }

      if (secondInside && firstInside) {
        const followsSecond: bool = inLaneAhead(i, j);
        const followsFirst: bool = inLaneAhead(j, i);
        if (followsSecond && !followsFirst) {
          store<u8>(heldPtr + i, 1);
          if (recordWaiters) pushYieldWait(i, j);
          break;
        }
        if (followsFirst && !followsSecond) {
          store<u8>(heldPtr + j, 1);
          if (recordWaiters) pushYieldWait(j, i);
          continue;
        }
      }

      if (secondInside && !firstInside) {
        if (passagesOverlapEnvs(bSegs, bCount, load<i32>(forecastNextPtr + i * 4), load<i32>(forecastNextCountPtr + i * 4))) {
          store<u8>(heldPtr + i, 1);
          if (recordWaiters) pushYieldWait(i, j);
          break;
        }
      } else if (passagesOverlapEnvs(aSegs, aCount, load<i32>(forecastNextPtr + j * 4), load<i32>(forecastNextCountPtr + j * 4))) {
        store<u8>(heldPtr + j, 1);
        if (recordWaiters) pushYieldWait(j, i);
      }
    }
  }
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
