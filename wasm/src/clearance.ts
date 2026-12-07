// 48-slice ClearanceWorld vehicle sweep and deadlock backoff kernel.
// Matches src/runtime/clearance-world.ts and clearance-deadlock.ts.

import { courseSweep, poseOnCourse, samePoseVals } from "./course";
import { BOX_BYTES, GRID_MIN_ITEMS, gridBuild, gridInsert, gridNear, writeEnvelopesBox } from "./broadphase";
import { bodyFootprintAt, bodyFootprintPolyAt, hasPartner, initFootprint, pathPtrOf } from "./forecast";
import { runYieldingBodies } from "./yield";
import { envelopesOverlapAny, writeSweptEnvelope, writeSweptEnvelopes } from "./geometry";
import { hypot2 } from "./math";
import {
  allocSliceBytes,
  allocSliceBytes64,
  allocTempBytes,
  allocTempBytes64,
  deadlockRolePtr,
  deadlockSqueezePtr,
  ENV_BYTES,
  forecastStepPtr,
  hasMemoryError,
  headingPtr,
  heldPtr,
  occEnvCountPtr,
  occEnvPtr,
  outHeadingPtr,
  outMovedPtr,
  outPosXPtr,
  outPosYPtr,
  outPosZPtr,
  outProgressStepsPtr,
  outSliceStepsPtr,
  outTrailPtr,
  outWaitingPtr,
  pathLenPtr,
  posXPtr,
  posYPtr,
  posZPtr,
  progressStepsPtr,
  resetSliceScratch,
  resetTickScratch,
  sizeHPtr,
  sizeLPtr,
  sizeWPtr,
  stopAtPtr,
  tempMark,
  tempRewind,
  totalStepsPtr
} from "./memory";

function tryBackOff(idx: i32, totalCount: i32, grid: i32, boxes: i32): bool {
  const before: f64 = load<f64>(progressStepsPtr + idx * 8);
  if (before <= 0.0) return false;
  const totalSteps: f64 = load<f64>(totalStepsPtr + idx * 8);
  const backStep: f64 = before - 1.0 > 0.0 ? before - 1.0 : 0.0;
  const pathPtr: i32 = pathPtrOf(idx);
  const pathLen: i32 = load<i32>(pathLenPtr + idx * 4);

  const mark: i64 = tempMark();
  const posesPtr: i32 = allocTempBytes(64);
  if (posesPtr < 0) {
    tempRewind(mark);
    return false;
  }
  store<f64>(posesPtr, load<f64>(posXPtr + idx * 8));
  store<f64>(posesPtr + 8, load<f64>(posYPtr + idx * 8));
  store<f64>(posesPtr + 16, load<f64>(posZPtr + idx * 8));
  store<f64>(posesPtr + 24, load<f64>(headingPtr + idx * 8));
  poseOnCourse(pathPtr, pathLen, backStep / totalSteps, posesPtr + 32);

  const sizeL: f64 = load<f64>(sizeLPtr + idx * 8);
  const sizeW: f64 = load<f64>(sizeWPtr + idx * 8);
  const sizeH: f64 = load<f64>(sizeHPtr + idx * 8);
  const sweptPtr: i32 = allocSliceBytes(ENV_BYTES);
  if (sweptPtr < 0 || !writeSweptEnvelope(sizeL, sizeW, sizeH, posesPtr, 2, sweptPtr, 0, false)) {
    tempRewind(mark);
    return false;
  }

  for (let other: i32 = 0; other < totalCount; other++) {
    if (other === idx) continue;
    if (envelopesOverlapAny(sweptPtr, 1, load<i32>(occEnvPtr + other * 4), load<i32>(occEnvCountPtr + other * 4))) {
      tempRewind(mark);
      return false;
    }
  }

  store<i32>(occEnvPtr + idx * 4, sweptPtr);
  store<i32>(occEnvCountPtr + idx * 4, 1);
  refile(grid, boxes, idx, sweptPtr, 1);
  store<f64>(posXPtr + idx * 8, load<f64>(posesPtr + 32));
  store<f64>(posYPtr + idx * 8, load<f64>(posesPtr + 40));
  store<f64>(posZPtr + idx * 8, load<f64>(posesPtr + 48));
  store<f64>(headingPtr + idx * 8, load<f64>(posesPtr + 56));
  const ok: bool = writeSweptEnvelope(sizeL, sizeW, sizeH, posesPtr + 32, 1, bodyFootprintAt(idx), bodyFootprintPolyAt(idx), false);
  tempRewind(mark);
  if (!ok) return false;
  store<f64>(progressStepsPtr + idx * 8, backStep);
  store<f64>(forecastStepPtr + idx * 8, -1.0);
  store<i32>(outMovedPtr + idx * 4, 1);
  return true;
}

/** Files a body's new occupied envelopes in the slice's grid. */
function refile(grid: i32, boxes: i32, idx: i32, envPtr: i32, count: i32): void {
  if (grid < 0) return;
  writeEnvelopesBox(envPtr, count, ENV_BYTES, boxes + idx * BOX_BYTES);
  gridInsert(grid, idx, boxes + idx * BOX_BYTES);
}

export function stepBodies(totalCount: i32, activeCount: i32, slicesPerTick: i32): i32 {
  resetTickScratch();
  for (let b: i32 = 0; b < totalCount; b++) {
    if (!initFootprint(b)) return -1;
  }
  for (let i: i32 = 0; i < activeCount; i++) {
    store<f64>(forecastStepPtr + i * 8, -1.0);
    store<i32>(outMovedPtr + i * 4, 0);
    store<i32>(outWaitingPtr + i * 4, 0);
  }

  for (let slice: i32 = 0; slice < slicesPerTick; slice++) {
    resetSliceScratch();
    for (let b: i32 = 0; b < totalCount; b++) {
      store<i32>(occEnvPtr + b * 4, bodyFootprintAt(b));
      store<i32>(occEnvCountPtr + b * 4, 1);
    }
    // The grid hands each mover the occupants whose bounds may meet its sweep; the rest cannot block it.
    let grid: i32 = -1, boxes: i32 = 0, found: i32 = 0;
    if (totalCount >= GRID_MIN_ITEMS) {
      boxes = allocSliceBytes64(<u64>totalCount * <u64>BOX_BYTES);
      found = allocSliceBytes64(<u64>totalCount * 4 + 4);
      if (boxes < 0 || found < 0) return -1;
      for (let b: i32 = 0; b < totalCount; b++) writeEnvelopesBox(bodyFootprintAt(b), 1, ENV_BYTES, boxes + b * BOX_BYTES);
      grid = gridBuild(boxes, 0, totalCount, activeCount * 16, true);
      if (grid < 0) return -1;
    }

    if (!runYieldingBodies(activeCount, false)) return -1;

    for (let i: i32 = 0; i < activeCount; i++) {
      const role: i32 = load<i32>(deadlockRolePtr + i * 4);
      let waiting: bool = false;

      if (role === 2) {
        waiting = true;
        tryBackOff(i, totalCount, grid, boxes);
        if (hasMemoryError()) return -1;
      } else {
        const before: f64 = load<f64>(progressStepsPtr + i * 8);
        const totalSteps: f64 = load<f64>(totalStepsPtr + i * 8);
        const progress: f64 = before / totalSteps;
        const stopRaw: f64 = load<f64>(stopAtPtr + i * 8);
        const hasStop: bool = stopRaw >= 0.0;
        const boundary: f64 = hasStop && stopRaw < totalSteps ? stopRaw : totalSteps;
        const step: f64 = before + 1.0 < boundary ? before + 1.0 : boundary;
        const next: f64 = step / totalSteps;

        const pathPtr: i32 = pathPtrOf(i);
        const pathLen: i32 = load<i32>(pathLenPtr + i * 4);
        const mark: i64 = tempMark();
        const toPosePtr: i32 = allocTempBytes(32);
        const posesPtr: i32 = allocTempBytes64((<u64>pathLen + 4) * 32);
        if (toPosePtr < 0 || posesPtr < 0) {
          tempRewind(mark);
          return -1;
        }
        poseOnCourse(pathPtr, pathLen, next, toPosePtr);
        const toX: f64 = load<f64>(toPosePtr);
        const toY: f64 = load<f64>(toPosePtr + 8);
        const toZ: f64 = load<f64>(toPosePtr + 16);
        const toH: f64 = load<f64>(toPosePtr + 24);

        const curX: f64 = load<f64>(posXPtr + i * 8);
        const curY: f64 = load<f64>(posYPtr + i * 8);
        const curZ: f64 = load<f64>(posZPtr + i * 8);
        const curH: f64 = load<f64>(headingPtr + i * 8);

        const poseCount: i32 = courseSweep(
          pathPtr, pathLen, progress, next,
          curX, curY, curZ, curH,
          toX, toY, toZ, toH,
          posesPtr
        );

        waiting = load<u8>(heldPtr + i) !== 0 || (hasStop && step <= before);
        if (!waiting && (poseCount > 2 || !samePoseVals(curX, curY, curZ, curH, toX, toY, toZ, toH, 1e-8))) {
          const sizeL: f64 = load<f64>(sizeLPtr + i * 8);
          const sizeW: f64 = load<f64>(sizeWPtr + i * 8);
          const sizeH: f64 = load<f64>(sizeHPtr + i * 8);
          const sweptPtr: i32 = writeSweptEnvelopes(sizeL, sizeW, sizeH, posesPtr, poseCount, false);
          if (sweptPtr < 0) {
            tempRewind(mark);
            return -1;
          }
          const sweptCount: i32 = poseCount <= 2 ? 1 : poseCount - 1;
          const squeeze: bool = role === 1 && load<i32>(deadlockSqueezePtr + i * 4) !== 0;
          const myFoot: i32 = bodyFootprintAt(i);

          let near: i32 = -1;
          if (grid >= 0) {
            const queryBox: i32 = allocTempBytes(BOX_BYTES);
            if (queryBox < 0) {
              tempRewind(mark);
              return -1;
            }
            writeEnvelopesBox(sweptPtr, sweptCount, ENV_BYTES, queryBox);
            near = gridNear(grid, queryBox, found);
          }
          const visits: i32 = near < 0 ? totalCount : near;
          for (let k: i32 = 0; k < visits; k++) {
            const other: i32 = near < 0 ? k : load<i32>(found + k * 4);
            if (other === i) continue;
            if (squeeze && hasPartner(i, other)) continue;
            const otherOcc: i32 = load<i32>(occEnvPtr + other * 4);
            const otherCount: i32 = load<i32>(occEnvCountPtr + other * 4);
            if (!envelopesOverlapAny(sweptPtr, sweptCount, otherOcc, otherCount)) continue;
            const ox: f64 = load<f64>(posXPtr + other * 8);
            const oz: f64 = load<f64>(posZPtr + other * 8);
            if (
              envelopesOverlapAny(myFoot, 1, otherOcc, otherCount) &&
              hypot2(toX - ox, toZ - oz) > hypot2(curX - ox, curZ - oz) + 1e-6
            ) {
              continue;
            }
            waiting = true;
            break;
          }

          if (!waiting) {
            store<f64>(posXPtr + i * 8, toX);
            store<f64>(posYPtr + i * 8, toY);
            store<f64>(posZPtr + i * 8, toZ);
            store<f64>(headingPtr + i * 8, toH);
            if (!writeSweptEnvelope(sizeL, sizeW, sizeH, toPosePtr, 1, myFoot, bodyFootprintPolyAt(i), false)) {
              tempRewind(mark);
              return -1;
            }
            store<i32>(occEnvPtr + i * 4, sweptPtr);
            store<i32>(occEnvCountPtr + i * 4, sweptCount);
            refile(grid, boxes, i, sweptPtr, sweptCount);
            store<i32>(outMovedPtr + i * 4, 1);
          }
        }
        tempRewind(mark);
        if (!waiting) {
          store<f64>(progressStepsPtr + i * 8, step);
        }
      }

      store<i32>(outWaitingPtr + i * 4, waiting ? 1 : 0);
      const slotIdx: i32 = i * slicesPerTick + slice;
      store<f64>(outSliceStepsPtr + slotIdx * 8, load<f64>(progressStepsPtr + i * 8));
      const trailSlot: i32 = outTrailPtr + slotIdx * 32;
      store<f64>(trailSlot, load<f64>(posXPtr + i * 8));
      store<f64>(trailSlot + 8, load<f64>(posYPtr + i * 8));
      store<f64>(trailSlot + 16, load<f64>(posZPtr + i * 8));
      store<f64>(trailSlot + 24, load<f64>(headingPtr + i * 8));
    }
  }

  for (let i: i32 = 0; i < activeCount; i++) {
    store<f64>(outPosXPtr + i * 8, load<f64>(posXPtr + i * 8));
    store<f64>(outPosYPtr + i * 8, load<f64>(posYPtr + i * 8));
    store<f64>(outPosZPtr + i * 8, load<f64>(posZPtr + i * 8));
    store<f64>(outHeadingPtr + i * 8, load<f64>(headingPtr + i * 8));
    store<f64>(outProgressStepsPtr + i * 8, load<f64>(progressStepsPtr + i * 8));
  }
  return hasMemoryError() ? -1 : activeCount;
}
