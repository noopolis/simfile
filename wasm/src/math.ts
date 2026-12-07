// Use the host math functions to match the JS core on every JS engine.
@external("math", "cos")
declare function hostCos(x: f64): f64;

@external("math", "sin")
declare function hostSin(x: f64): f64;

@external("math", "hypot2")
declare function hostHypot2(a: f64, b: f64): f64;

@external("math", "hypot3")
declare function hostHypot3(a: f64, b: f64, c: f64): f64;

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
  return hostHypot2(a, b);
}

@inline
export function hypot3(a: f64, b: f64, c: f64): f64 {
  return hostHypot3(a, b, c);
}
