// Course interpolation and sweep primitives matching src/kernel/course.ts
// and courseSweep/courseHorizon in src/runtime/clearance-geometry.ts.

import { angleDiff, hypot3 } from "./math";

@inline
export function upperBound(pathBytePtr: i32, pathLen: i32, progress: f64): i32 {
  let lo: i32 = 0;
  let hi: i32 = pathLen;
  while (lo < hi) {
    const mid: i32 = (lo + hi) >>> 1;
    const p: f64 = load<f64>(pathBytePtr + mid * 40);
    if (p <= progress) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function poseOnCourse(pathBytePtr: i32, pathLen: i32, progress: f64, outPosePtr: i32): void {
  const i: i32 = upperBound(pathBytePtr, pathLen, progress);
  if (i === 0 || i === pathLen) {
    const idx: i32 = i !== 0 ? i - 1 : 0;
    const st: i32 = pathBytePtr + idx * 40;
    store<f64>(outPosePtr, load<f64>(st + 8));
    store<f64>(outPosePtr + 8, load<f64>(st + 16));
    store<f64>(outPosePtr + 16, load<f64>(st + 24));
    store<f64>(outPosePtr + 24, load<f64>(st + 32));
    return;
  }
  const a: i32 = pathBytePtr + (i - 1) * 40;
  const b: i32 = pathBytePtr + i * 40;
  const ap: f64 = load<f64>(a);
  const bp: f64 = load<f64>(b);
  const f: f64 = (progress - ap) / (bp - ap);
  const ax: f64 = load<f64>(a + 8);
  const ay: f64 = load<f64>(a + 16);
  const az: f64 = load<f64>(a + 24);
  const ah: f64 = load<f64>(a + 32);
  store<f64>(outPosePtr, ax + (load<f64>(b + 8) - ax) * f);
  store<f64>(outPosePtr + 8, ay + (load<f64>(b + 16) - ay) * f);
  store<f64>(outPosePtr + 16, az + (load<f64>(b + 24) - az) * f);
  store<f64>(outPosePtr + 24, ah + angleDiff(ah, load<f64>(b + 32)) * f);
}

@inline
export function samePoseVals(
  ax: f64, ay: f64, az: f64, ah: f64,
  bx: f64, by: f64, bz: f64, bh: f64,
  tolerance: f64
): bool {
  return hypot3(ax - bx, ay - by, az - bz) < tolerance && Math.abs(angleDiff(ah, bh)) < tolerance;
}

export function courseHorizon(
  pathBytePtr: i32,
  pathLen: i32,
  start: f64,
  fromX: f64,
  fromY: f64,
  fromZ: f64,
  fromH: f64,
  distance: f64
): f64 {
  let px: f64 = fromX;
  let py: f64 = fromY;
  let pz: f64 = fromZ;
  let ph: f64 = fromH;
  let progress: f64 = start;
  let rem: f64 = distance;
  for (let i: i32 = upperBound(pathBytePtr, pathLen, start); i < pathLen; i++) {
    const st: i32 = pathBytePtr + i * 40;
    const sp: f64 = load<f64>(st);
    const ex: f64 = load<f64>(st + 8);
    const ey: f64 = load<f64>(st + 16);
    const ez: f64 = load<f64>(st + 24);
    const eh: f64 = load<f64>(st + 32);
    if (samePoseVals(px, py, pz, ph, ex, ey, ez, eh, 1e-8)) break;
    const len: f64 = hypot3(ex - px, ey - py, ez - pz);
    if (len >= rem) return progress + (sp - progress) * rem / len;
    rem -= len;
    px = ex;
    py = ey;
    pz = ez;
    ph = eh;
    progress = sp;
  }
  return progress;
}

export function courseSweep(
  pathBytePtr: i32,
  pathLen: i32,
  start: f64,
  end: f64,
  fromX: f64,
  fromY: f64,
  fromZ: f64,
  fromH: f64,
  toX: f64,
  toY: f64,
  toZ: f64,
  toH: f64,
  outPosesPtr: i32
): i32 {
  store<f64>(outPosesPtr, fromX);
  store<f64>(outPosesPtr + 8, fromY);
  store<f64>(outPosesPtr + 16, fromZ);
  store<f64>(outPosesPtr + 24, fromH);
  let count: i32 = 1;
  for (let i: i32 = upperBound(pathBytePtr, pathLen, start); i < pathLen; i++) {
    const st: i32 = pathBytePtr + i * 40;
    if (load<f64>(st) >= end) break;
    const dst: i32 = outPosesPtr + count * 32;
    store<f64>(dst, load<f64>(st + 8));
    store<f64>(dst + 8, load<f64>(st + 16));
    store<f64>(dst + 16, load<f64>(st + 24));
    store<f64>(dst + 24, load<f64>(st + 32));
    count += 1;
  }
  const lastDst: i32 = outPosesPtr + count * 32;
  store<f64>(lastDst, toX);
  store<f64>(lastDst + 8, toY);
  store<f64>(lastDst + 16, toZ);
  store<f64>(lastDst + 24, toH);
  return count + 1;
}
