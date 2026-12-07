import { EMBEDDED_WASM_BASE64, EMBEDDED_WASM_BYTES, EMBEDDED_WASM_SHA256 } from "./embedded-binary.js";

/** Binary ABI version expected between `src/wasm/` and `dist/wasm/simfile-core.wasm`. */
export const WASM_CORE_ABI_VERSION = 1;

export interface WasmCoreExports {
  readonly memory: WebAssembly.Memory;
  abiVersion(): number;
  configure(
    maxBodies: number,
    slicesPerTick: number,
    maxPartners: number,
    maxWaitPairs: number,
    pathFloatsCap: number
  ): number;
  resetPaths(): void;
  allocPath(stationCount: number): number;
  getPosXPtr(): number;
  getPosYPtr(): number;
  getPosZPtr(): number;
  getHeadingPtr(): number;
  getSizeLPtr(): number;
  getSizeWPtr(): number;
  getSizeHPtr(): number;
  getProgressStepsPtr(): number;
  getTotalStepsPtr(): number;
  getStopAtPtr(): number;
  getYieldPriorityPtr(): number;
  getDeadlockRolePtr(): number;
  getDeadlockSqueezePtr(): number;
  getCanDrivePtr(): number;
  getPathOffsetPtr(): number;
  getPathLenPtr(): number;
  getPartnerOffsetPtr(): number;
  getPartnerCountPtr(): number;
  getPartnerIdsPtr(): number;
  getPathArenaPtr(): number;
  getOutPosXPtr(): number;
  getOutPosYPtr(): number;
  getOutPosZPtr(): number;
  getOutHeadingPtr(): number;
  getOutProgressStepsPtr(): number;
  getOutWaitingPtr(): number;
  getOutMovedPtr(): number;
  getOutTrailPtr(): number;
  getOutSliceStepsPtr(): number;
  getOutWaitPairsPtr(): number;
  getOutNextOverlapPairsPtr(): number;
  computeDeadlockWaitGraph(totalCount: number, activeCount: number): number;
  getYieldWaitCount(): number;
  getNextOverlapCount(): number;
  stepClearanceBodies(totalCount: number, activeCount: number, slicesPerTick: number): number;
  probeAngle(a: number, b: number): number;
  probeCos(x: number): number;
  probeSin(x: number): number;
  probeHypot2(a: number, b: number): number;
  probeHypot3(a: number, b: number, c: number): number;
}

export type WasmCoreSource = Uint8Array | ArrayBuffer | WebAssembly.Module | Response;

const BASE64_TABLE = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i += 1) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

/** Pure-JS base64 decoder with zero Node/DOM globals (`Buffer`, `atob`). */
export const decodeBase64Bytes = (base64: string): Uint8Array => {
  const len = base64.length;
  let pad = 0;
  if (len > 0 && base64.charCodeAt(len - 1) === 61) pad += 1;
  if (len > 1 && base64.charCodeAt(len - 2) === 61) pad += 1;
  const out = new Uint8Array(((len * 3) >>> 2) - pad);
  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = BASE64_TABLE[base64.charCodeAt(i)] ?? 0;
    const c1 = BASE64_TABLE[base64.charCodeAt(i + 1)] ?? 0;
    const c2 = i + 2 < len && base64.charCodeAt(i + 2) !== 61 ? (BASE64_TABLE[base64.charCodeAt(i + 2)] ?? 0) : 0;
    const c3 = i + 3 < len && base64.charCodeAt(i + 3) !== 61 ? (BASE64_TABLE[base64.charCodeAt(i + 3)] ?? 0) : 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < out.length) out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < out.length) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < out.length) out[outIdx++] = triple & 0xff;
  }
  return out;
};

let cachedEmbeddedBytes: Uint8Array | undefined;
let cachedModule: WebAssembly.Module | undefined;

export const getEmbeddedWasmBytes = (): Uint8Array => {
  if (!cachedEmbeddedBytes) {
    cachedEmbeddedBytes = decodeBase64Bytes(EMBEDDED_WASM_BASE64);
  }
  return cachedEmbeddedBytes;
};

const isWasmCoreExports = (raw: WebAssembly.Exports): raw is WebAssembly.Exports & WasmCoreExports =>
  raw.memory instanceof WebAssembly.Memory
  && typeof raw.abiVersion === "function"
  && typeof raw.configure === "function"
  && typeof raw.stepClearanceBodies === "function"
  && typeof raw.computeDeadlockWaitGraph === "function"
  && (raw.abiVersion as () => number)() === WASM_CORE_ABI_VERSION;

const toBufferSource = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.slice().buffer;

const compileModuleAsync = async (source?: WasmCoreSource): Promise<WebAssembly.Module> => {
  if (source instanceof WebAssembly.Module) return source;
  if (typeof Response !== "undefined" && source instanceof Response) {
    if (typeof WebAssembly.compileStreaming === "function") {
      try {
        return await WebAssembly.compileStreaming(source.clone());
      } catch {
        // Fall through to arrayBuffer compile when MIME type is not application/wasm.
      }
    }
    return WebAssembly.compile(await source.arrayBuffer());
  }
  if (source instanceof ArrayBuffer) return WebAssembly.compile(source);
  if (source instanceof Uint8Array) return WebAssembly.compile(toBufferSource(source));
  return WebAssembly.compile(toBufferSource(getEmbeddedWasmBytes()));
};

/**
 * Compiles and caches the Wasm core module asynchronously (for streaming fetch in
 * browsers or file loading in Node). Returns `true` when ready, `false` on fallback.
 */
export const initWasmCore = async (source?: WasmCoreSource): Promise<boolean> => {
  if (typeof WebAssembly === "undefined") return false;
  try {
    const mod = await compileModuleAsync(source);
    const instance = await WebAssembly.instantiate(mod);
    if (!isWasmCoreExports(instance.exports)) return false;
    cachedModule = mod;
    return true;
  } catch {
    return false;
  }
};

/**
 * Instantiates a fresh isolated Wasm core instance synchronously.
 * Uses the pre-compiled module from `initWasmCore` when present, else compiles
 * the verified embedded bytes. Returns `undefined` if WebAssembly is unavailable
 * or blocked so callers can fall back to the JS path cleanly.
 */
export const createWasmCoreInstance = (): WasmCoreExports | undefined => {
  if (typeof WebAssembly === "undefined") return undefined;
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(toBufferSource(getEmbeddedWasmBytes()));
    }
    const instance = new WebAssembly.Instance(cachedModule);
    return isWasmCoreExports(instance.exports) ? instance.exports : undefined;
  } catch {
    return undefined;
  }
};

/** Clears the cached compiled module (primarily for tests verifying external `.wasm` loads and fallback). */
export const resetWasmCoreCache = (): void => {
  cachedModule = undefined;
};

export { EMBEDDED_WASM_BYTES, EMBEDDED_WASM_SHA256 };
