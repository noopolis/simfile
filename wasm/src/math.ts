// Deterministic IEEE 754 f64 math helpers matching Simfile JS semantics.

export const PI: f64 = 3.141592653589793;
export const TAU: f64 = 6.283185307179586;

@inline
export function angleDiff(a: f64, b: f64): f64 {
  const delta: f64 = (b - a) % TAU;
  if (delta > PI) return delta - TAU;
  return delta < -PI ? delta + TAU : delta;
}

@inline
export function cosF64(x: f64): f64 {
  return Math.cos(x);
}

@inline
export function sinF64(x: f64): f64 {
  return Math.sin(x);
}

@inline
export function hypot2(a: f64, b: f64): f64 {
  const aa: f64 = Math.abs(a);
  const bb: f64 = Math.abs(b);
  const maxVal: f64 = aa > bb ? aa : bb;
  if (maxVal === 0.0) return 0.0;
  if (!isFinite(maxVal)) return Infinity;
  const ra: f64 = aa / maxVal;
  const rb: f64 = bb / maxVal;
  return maxVal * Math.sqrt(ra * ra + rb * rb);
}

@inline
export function hypot3(a: f64, b: f64, c: f64): f64 {
  const aa: f64 = Math.abs(a);
  const bb: f64 = Math.abs(b);
  const cc: f64 = Math.abs(c);
  let maxVal: f64 = aa > bb ? aa : bb;
  if (cc > maxVal) maxVal = cc;
  if (maxVal === 0.0) return 0.0;
  if (!isFinite(maxVal)) return Infinity;
  const ra: f64 = aa / maxVal;
  const rb: f64 = bb / maxVal;
  const rc: f64 = cc / maxVal;
  return maxVal * Math.sqrt(ra * ra + rb * rb + rc * rc);
}
