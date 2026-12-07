// Linear-memory convex hull, sweptEnvelope, and SAT overlap primitives matching
// src/runtime/clearance-geometry.ts in strict IEEE 754 f64 order.

import { angleDiff, cosF64, hypot2, sinF64 } from "./math";
import {
  allocForecastBytes64,
  allocSliceBytes64,
  allocTempBytes64,
  ENV_BYTES,
  hasMemoryError,
  tempMark,
  tempRewind
} from "./memory";

// Envelope binary layout (64 bytes):
// +0  polyPtr (i32)
// +4  polyLen (i32)
// +8  padding (f64)
// +16 minX    (f64)
// +24 maxX    (f64)
// +32 minY    (f64)
// +40 maxY    (f64)
// +48 minZ    (f64)
// +56 maxZ    (f64)

@inline
function cross2(ax: f64, az: f64, bx: f64, bz: f64, cx: f64, cz: f64): f64 {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

@inline
function swapPt(ptsPtr: i32, a: i32, b: i32): void {
  const pa: i32 = ptsPtr + a * 16;
  const pb: i32 = ptsPtr + b * 16;
  const ax: f64 = load<f64>(pa);
  const az: f64 = load<f64>(pa + 8);
  store<f64>(pa, load<f64>(pb));
  store<f64>(pa + 8, load<f64>(pb + 8));
  store<f64>(pb, ax);
  store<f64>(pb + 8, az);
}

@inline
function ptLess(ptsPtr: i32, a: i32, b: i32): bool {
  const ax: f64 = load<f64>(ptsPtr + a * 16);
  const bx: f64 = load<f64>(ptsPtr + b * 16);
  if (ax !== bx) return ax < bx;
  return load<f64>(ptsPtr + a * 16 + 8) < load<f64>(ptsPtr + b * 16 + 8);
}

function siftDown(ptsPtr: i32, root: i32, end: i32): void {
  let r: i32 = root;
  while (true) {
    let child: i32 = (r << 1) + 1;
    if (child >= end) return;
    if (child + 1 < end && ptLess(ptsPtr, child, child + 1)) child += 1;
    if (!ptLess(ptsPtr, r, child)) return;
    swapPt(ptsPtr, r, child);
    r = child;
  }
}

// Deterministic in-place sort of (x, z) point pairs (16 bytes each).
function sortPoints(ptsPtr: i32, count: i32): void {
  if (count <= 32) {
    for (let i: i32 = 1; i < count; i++) {
      const ix: f64 = load<f64>(ptsPtr + i * 16);
      const iz: f64 = load<f64>(ptsPtr + i * 16 + 8);
      let j: i32 = i - 1;
      while (j >= 0) {
        const jx: f64 = load<f64>(ptsPtr + j * 16);
        const jz: f64 = load<f64>(ptsPtr + j * 16 + 8);
        if (jx < ix || (jx === ix && jz <= iz)) break;
        store<f64>(ptsPtr + (j + 1) * 16, jx);
        store<f64>(ptsPtr + (j + 1) * 16 + 8, jz);
        j -= 1;
      }
      store<f64>(ptsPtr + (j + 1) * 16, ix);
      store<f64>(ptsPtr + (j + 1) * 16 + 8, iz);
    }
    return;
  }
  for (let start: i32 = (count >>> 1) - 1; start >= 0; start--) {
    siftDown(ptsPtr, start, count);
  }
  for (let end: i32 = count - 1; end > 0; end--) {
    swapPt(ptsPtr, 0, end);
    siftDown(ptsPtr, 0, end);
  }
}

// Andrew's monotone chain convex hull matching clearance-geometry.ts `hull`.
function buildHull(ptsPtr: i32, count: i32, lowerPtr: i32, upperPtr: i32, outPolyPtr: i32): i32 {
  sortPoints(ptsPtr, count);
  let lLen: i32 = 0;
  for (let i: i32 = 0; i < count; i++) {
    const px: f64 = load<f64>(ptsPtr + i * 16);
    const pz: f64 = load<f64>(ptsPtr + i * 16 + 8);
    while (lLen >= 2) {
      const aPtr: i32 = lowerPtr + (lLen - 2) * 16;
      const bPtr: i32 = lowerPtr + (lLen - 1) * 16;
      if (cross2(load<f64>(aPtr), load<f64>(aPtr + 8), load<f64>(bPtr), load<f64>(bPtr + 8), px, pz) <= 0.0) {
        lLen -= 1;
      } else {
        break;
      }
    }
    store<f64>(lowerPtr + lLen * 16, px);
    store<f64>(lowerPtr + lLen * 16 + 8, pz);
    lLen += 1;
  }
  let uLen: i32 = 0;
  for (let i: i32 = count - 1; i >= 0; i--) {
    const px: f64 = load<f64>(ptsPtr + i * 16);
    const pz: f64 = load<f64>(ptsPtr + i * 16 + 8);
    while (uLen >= 2) {
      const aPtr: i32 = upperPtr + (uLen - 2) * 16;
      const bPtr: i32 = upperPtr + (uLen - 1) * 16;
      if (cross2(load<f64>(aPtr), load<f64>(aPtr + 8), load<f64>(bPtr), load<f64>(bPtr + 8), px, pz) <= 0.0) {
        uLen -= 1;
      } else {
        break;
      }
    }
    store<f64>(upperPtr + uLen * 16, px);
    store<f64>(upperPtr + uLen * 16 + 8, pz);
    uLen += 1;
  }
  if (lLen > 0) lLen -= 1;
  if (uLen > 0) uLen -= 1;
  memory.copy(outPolyPtr, lowerPtr, lLen * 16);
  memory.copy(outPolyPtr + lLen * 16, upperPtr, uLen * 16);
  return lLen + uLen;
}

export function writeSweptEnvelope(
  sizeL: f64,
  sizeW: f64,
  sizeH: f64,
  posesPtr: i32,
  poseCount: i32,
  envPtr: i32,
  fixedPolyPtr: i32,
  persistent: bool
): bool {
  const radius: f64 = hypot2(sizeL, sizeW) / 2.0;
  const halfL: f64 = sizeL / 2.0;
  const halfW: f64 = sizeW / 2.0;
  const ptBytes64: u64 = <u64>poseCount * 64;
  const ptCount: i32 = poseCount * 4;

  const mark: i64 = tempMark();
  const ptsPtr: i32 = allocTempBytes64(ptBytes64);
  const lowerPtr: i32 = allocTempBytes64(ptBytes64);
  const upperPtr: i32 = allocTempBytes64(ptBytes64);
  const polyScratch: i32 = allocTempBytes64(ptBytes64);
  if (ptsPtr < 0 || lowerPtr < 0 || upperPtr < 0 || polyScratch < 0) {
    tempRewind(mark);
    return false;
  }

  let minX: f64 = Infinity;
  let minY: f64 = Infinity;
  let minZ: f64 = Infinity;
  let maxX: f64 = -Infinity;
  let maxY: f64 = -Infinity;
  let maxZ: f64 = -Infinity;

  const firstDir: f64 = load<f64>(posesPtr + 24);
  const lastDir: f64 = load<f64>(posesPtr + (poseCount - 1) * 32 + 24);
  let turn: f64 = Math.abs(angleDiff(firstDir, lastDir));
  let prevDir: f64 = firstDir;
  let dx: f64 = 0.0;
  let dz: f64 = 0.0;
  let pOut: i32 = 0;

  for (let i: i32 = 0; i < poseCount; i++) {
    const pPtr: i32 = posesPtr + i * 32;
    const x: f64 = load<f64>(pPtr);
    const y: f64 = load<f64>(pPtr + 8);
    const z: f64 = load<f64>(pPtr + 16);
    const dir: f64 = load<f64>(pPtr + 24);
    if (i === 0 || dir !== prevDir) {
      dx = cosF64(dir);
      dz = sinF64(dir);
    }
    if (i > 0) {
      const stepTurn: f64 = Math.abs(angleDiff(prevDir, dir));
      if (stepTurn > turn) turn = stepTurn;
    }
    prevDir = dir;
    if (y < minY) minY = y;
    const yTop: f64 = y + sizeH;
    if (yTop > maxY) maxY = yTop;

    for (let aIdx: i32 = 0; aIdx < 2; aIdx++) {
      const along: f64 = aIdx === 0 ? -halfL : halfL;
      for (let sIdx: i32 = 0; sIdx < 2; sIdx++) {
        const side: f64 = sIdx === 0 ? -halfW : halfW;
        const xx: f64 = x + dx * along - dz * side;
        const zz: f64 = z + dz * along + dx * side;
        if (xx < minX) minX = xx;
        if (xx > maxX) maxX = xx;
        if (zz < minZ) minZ = zz;
        if (zz > maxZ) maxZ = zz;
        store<f64>(ptsPtr + pOut * 16, xx);
        store<f64>(ptsPtr + pOut * 16 + 8, zz);
        pOut += 1;
      }
    }
  }

  const padding: f64 = radius * (1.0 - cosF64(turn / 2.0)) + 0.001;
  const polyLen: i32 = buildHull(ptsPtr, ptCount, lowerPtr, upperPtr, polyScratch);
  const polyBytes64: u64 = <u64>polyLen * 16;

  let finalPolyPtr: i32 = fixedPolyPtr;
  if (finalPolyPtr === 0) {
    finalPolyPtr = persistent ? allocForecastBytes64(polyBytes64) : allocSliceBytes64(polyBytes64);
    if (finalPolyPtr < 0) {
      tempRewind(mark);
      return false;
    }
  }
  memory.copy(finalPolyPtr, polyScratch, <usize>polyBytes64);
  tempRewind(mark);

  store<i32>(envPtr, finalPolyPtr);
  store<i32>(envPtr + 4, polyLen);
  store<f64>(envPtr + 8, padding);
  store<f64>(envPtr + 16, minX - padding);
  store<f64>(envPtr + 24, maxX + padding);
  store<f64>(envPtr + 32, minY);
  store<f64>(envPtr + 40, maxY);
  store<f64>(envPtr + 48, minZ - padding);
  store<f64>(envPtr + 56, maxZ + padding);
  return true;
}

export function writeSweptEnvelopes(
  sizeL: f64,
  sizeW: f64,
  sizeH: f64,
  posesPtr: i32,
  poseCount: i32,
  persistent: bool
): i32 {
  if (poseCount <= 2) {
    const envsPtr: i32 = persistent
      ? allocForecastBytes64(<u64>ENV_BYTES)
      : allocSliceBytes64(<u64>ENV_BYTES);
    if (envsPtr < 0) return -1;
    if (!writeSweptEnvelope(sizeL, sizeW, sizeH, posesPtr, poseCount, envsPtr, 0, persistent)) {
      return -1;
    }
    return envsPtr;
  }
  const segCount: i32 = poseCount - 1;
  const envsBytes64: u64 = <u64>segCount * <u64>ENV_BYTES;
  const envsPtr: i32 = persistent ? allocForecastBytes64(envsBytes64) : allocSliceBytes64(envsBytes64);
  if (envsPtr < 0) return -1;
  for (let i: i32 = 1; i < poseCount; i++) {
    if (!writeSweptEnvelope(sizeL, sizeW, sizeH, posesPtr + (i - 1) * 32, 2, envsPtr + (i - 1) * ENV_BYTES, 0, persistent)) {
      return -1;
    }
    if (hasMemoryError()) return -1;
  }
  return envsPtr;
}

function separatingEdge(firstPtr: i32, secondPtr: i32): bool {
  const pPtr: i32 = load<i32>(firstPtr);
  const pLen: i32 = load<i32>(firstPtr + 4);
  const qPtr: i32 = load<i32>(secondPtr);
  const qLen: i32 = load<i32>(secondPtr + 4);
  const padSum: f64 = load<f64>(firstPtr + 8) + load<f64>(secondPtr + 8);
  for (let i: i32 = 0; i < pLen; i++) {
    const aPtr: i32 = pPtr + i * 16;
    const nextIdx: i32 = i + 1 < pLen ? i + 1 : 0;
    const bPtr: i32 = pPtr + nextIdx * 16;
    const ax: f64 = load<f64>(aPtr);
    const az: f64 = load<f64>(aPtr + 8);
    const dx: f64 = load<f64>(bPtr) - ax;
    const dz: f64 = load<f64>(bPtr + 8) - az;
    const negTol: f64 = -(padSum * hypot2(dx, dz));
    let allNeg: bool = true;
    for (let j: i32 = 0; j < qLen; j++) {
      const qp: i32 = qPtr + j * 16;
      const crossVal: f64 = dx * (load<f64>(qp + 8) - az) - dz * (load<f64>(qp) - ax);
      if (!(crossVal < negTol)) {
        allNeg = false;
        break;
      }
    }
    if (allNeg) return true;
  }
  return false;
}

@inline
export function aabbOverlaps(aPtr: i32, bPtr: i32): bool {
  return !(
    load<f64>(aPtr + 24) <= load<f64>(bPtr + 16) ||
    load<f64>(bPtr + 24) <= load<f64>(aPtr + 16) ||
    load<f64>(aPtr + 56) <= load<f64>(bPtr + 48) ||
    load<f64>(bPtr + 56) <= load<f64>(aPtr + 48) ||
    load<f64>(aPtr + 40) <= load<f64>(bPtr + 32) ||
    load<f64>(bPtr + 40) <= load<f64>(aPtr + 32)
  );
}

@inline
export function satOverlaps(aPtr: i32, bPtr: i32): bool {
  return !separatingEdge(aPtr, bPtr) && !separatingEdge(bPtr, aPtr);
}

@inline
export function envelopesOverlap(aPtr: i32, bPtr: i32): bool {
  if (!aabbOverlaps(aPtr, bPtr)) return false;
  return satOverlaps(aPtr, bPtr);
}

export function envelopesOverlapAny(aPtr: i32, countA: i32, bPtr: i32, countB: i32): bool {
  for (let i: i32 = 0; i < countA; i++) {
    const fa: i32 = aPtr + i * ENV_BYTES;
    for (let j: i32 = 0; j < countB; j++) {
      if (envelopesOverlap(fa, bPtr + j * ENV_BYTES)) return true;
    }
  }
  return false;
}
