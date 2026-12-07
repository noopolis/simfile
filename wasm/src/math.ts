// Deterministic IEEE 754 f64 math helpers matching JS/V8 bit-for-bit.
// - sin/cos: imported directly from host Math.sin/Math.cos so JS and Wasm match
//   bit-for-bit on every platform (macOS arm64 FMA V8, Linux x86_64 V8, JSC, SpiderMonkey).
// - hypot2/hypot3: exact port of V8's src/builtins/math.tq max-scaled compensated sum.

@external("math", "cos")
declare function hostCos(x: f64): f64;

@external("math", "sin")
declare function hostSin(x: f64): f64;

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
  return hostCos(x);
}

@inline
export function sinF64(x: f64): f64 {
  return hostSin(x);
}

@inline
export function hypot2(a: f64, b: f64): f64 {
  const aa: f64 = Math.abs(a);
  const bb: f64 = Math.abs(b);
  if (aa === Infinity || bb === Infinity) return Infinity;
  if (isNaN(aa) || isNaN(bb)) return NaN;
  const maxVal: f64 = aa > bb ? aa : bb;
  if (maxVal === 0.0) return 0.0;
  const ra: f64 = aa / maxVal;
  const rb: f64 = bb / maxVal;
  return Math.sqrt(ra * ra + rb * rb) * maxVal;
}

@inline
export function hypot3(a: f64, b: f64, c: f64): f64 {
  const aa: f64 = Math.abs(a);
  const bb: f64 = Math.abs(b);
  const cc: f64 = Math.abs(c);
  if (aa === Infinity || bb === Infinity || cc === Infinity) return Infinity;
  if (isNaN(aa) || isNaN(bb) || isNaN(cc)) return NaN;
  let maxVal: f64 = aa > bb ? aa : bb;
  if (cc > maxVal) maxVal = cc;
  if (maxVal === 0.0) return 0.0;
  const ra: f64 = aa / maxVal;
  const rb: f64 = bb / maxVal;
  const rc: f64 = cc / maxVal;
  const pa: f64 = ra * ra;
  const pb: f64 = rb * rb;
  const sumAB: f64 = pa + pb;
  const comp: f64 = (sumAB - pa) - pb;
  const pc: f64 = rc * rc - comp;
  return Math.sqrt(sumAB + pc) * maxVal;
}
