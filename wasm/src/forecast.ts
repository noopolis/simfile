// Body lookahead forecasts matching src/runtime/profile-yield.ts's approachingBody.

import { courseHorizon, courseSweep, poseOnCourse } from "./course";
import { writeSweptEnvelope, writeSweptEnvelopes } from "./geometry";
import { hypot3 } from "./math";
import {
  allocForecastBytes64, allocTempBytes, allocTempBytes64, bodyFootprintPolyPtr, bodyFootprintPtr, ENV_BYTES,
  forecastNextCountPtr, forecastNextPtr, forecastSegCountPtr, forecastSegPtr, forecastStepPtr, headingPtr,
  partnerCountPtr, partnerIdsPtr, partnerOffsetPtr, PASSAGE_BYTES, pathArenaBase, pathLenPtr, pathOffsetPtr,
  posXPtr, posYPtr, posZPtr, progressStepsPtr, sizeHPtr, sizeLPtr, sizeWPtr, stopAtPtr, tempMark, tempRewind,
  totalStepsPtr
} from "./memory";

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
  const count: i32 = <i32>Math.min(32.0, Math.ceil(ahead));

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
