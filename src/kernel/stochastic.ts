import { sha256Bytes, utf8Bytes } from "./sha256.js";

const TWO_POW_53 = 2 ** 53;

export interface UniformDrawInput {
  runSeed: string;
  generatorId: string;
  tick: number;
  drawIndex: number;
  min: number;
  max: number;
}

const normalizeSeed = (value: string): string => value.trim();

const sampleUnitInterval = (input: string): number => {
  const digest = sha256Bytes(utf8Bytes(input));
  const leading = new DataView(digest.buffer, digest.byteOffset, digest.byteLength).getBigUint64(0, false);
  return Number(leading >> 11n) / TWO_POW_53;
};

/** One unit draw in [0, 1) for a full stream key, such as a goal draw `run_seed:goal:<actor>:<goal>:<day>:<key>`. */
export const drawUnitForKey = (key: string): number => sampleUnitInterval(key);

export const drawUniform = ({
  runSeed,
  generatorId,
  tick,
  drawIndex,
  min,
  max
}: UniformDrawInput): number => {
  if (!Number.isFinite(tick) || !Number.isInteger(tick) || tick < 0) {
    throw new Error(`tick must be a non-negative integer: ${tick}`);
  }
  if (!Number.isFinite(drawIndex) || !Number.isInteger(drawIndex) || drawIndex < 0) {
    throw new Error(`drawIndex must be a non-negative integer: ${drawIndex}`);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new Error("distribution bounds must be finite numbers");
  }
  if (max < min) {
    throw new Error(`max must be >= min: ${min}..${max}`);
  }

  const key = `${normalizeSeed(runSeed)}:${normalizeSeed(generatorId)}:${tick}:${drawIndex}`;
  const unitValue = sampleUnitInterval(key);
  return min + (max - min) * unitValue;
};

// Acklam's rational approximation of the standard normal quantile (relative error below 1.2e-9).
const QUANTILE_A = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
const QUANTILE_B = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
const QUANTILE_C = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
const QUANTILE_D = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
const QUANTILE_LOW = 0.02425;

const polynomial = (coefficients: readonly number[], x: number): number =>
  coefficients.reduce((sum, coefficient) => sum * x + coefficient, 0);

/** The standard normal quantile of `p`, with `p` held inside (0, 1) so the tails stay finite. */
export const normalQuantile = (p: number): number => {
  const unit = Math.min(1 - 2 ** -53, Math.max(2 ** -53, p));
  if (unit < QUANTILE_LOW || unit > 1 - QUANTILE_LOW) {
    const tail = Math.sqrt(-2 * Math.log(unit < QUANTILE_LOW ? unit : 1 - unit));
    const value = polynomial(QUANTILE_C, tail) / (polynomial(QUANTILE_D, tail) * tail + 1);
    return unit < QUANTILE_LOW ? value : -value;
  }
  const centred = unit - 0.5, square = centred * centred;
  return polynomial(QUANTILE_A, square) * centred / (polynomial(QUANTILE_B, square) * square + 1);
};

export interface DrawStream {
  runSeed: string;
  generatorId: string;
  tick: number;
  drawIndex: number;
}

/** One unit draw in [0, 1) from the generator's seeded stream. */
export const drawUnit = (stream: DrawStream): number => drawUniform({ ...stream, min: 0, max: 1 });

/** One normal draw with the given mean and standard deviation (a negative deviation counts as zero). */
export const drawNormal = (stream: DrawStream, mean: number, deviation: number): number =>
  mean + Math.max(0, deviation) * normalQuantile(drawUnit(stream));

/** One exponential draw with the given mean (a mean at or below zero draws zero). */
export const drawExponential = (stream: DrawStream, mean: number): number =>
  mean > 0 ? -mean * Math.log(1 - drawUnit(stream)) : 0;
