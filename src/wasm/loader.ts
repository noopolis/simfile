/** Binary ABI version expected between `src/wasm/` and `dist/wasm/simfile-core.wasm`. */
export const WASM_CORE_ABI_VERSION = 2;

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
  memoryErrorCode(): number;
  setMemoryLimit(limitBytes: number): void;
  poolHighWaterBytes(): number;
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

const REQUIRED_WASM_FUNCTIONS: readonly Exclude<keyof WasmCoreExports, "memory">[] = [
  "abiVersion", "configure", "resetPaths", "allocPath",
  "memoryErrorCode", "setMemoryLimit", "poolHighWaterBytes",
  "getPosXPtr", "getPosYPtr", "getPosZPtr", "getHeadingPtr",
  "getSizeLPtr", "getSizeWPtr", "getSizeHPtr",
  "getProgressStepsPtr", "getTotalStepsPtr", "getStopAtPtr", "getYieldPriorityPtr",
  "getDeadlockRolePtr", "getDeadlockSqueezePtr", "getCanDrivePtr",
  "getPathOffsetPtr", "getPathLenPtr",
  "getPartnerOffsetPtr", "getPartnerCountPtr", "getPartnerIdsPtr", "getPathArenaPtr",
  "getOutPosXPtr", "getOutPosYPtr", "getOutPosZPtr", "getOutHeadingPtr",
  "getOutProgressStepsPtr", "getOutWaitingPtr", "getOutMovedPtr",
  "getOutTrailPtr", "getOutSliceStepsPtr", "getOutWaitPairsPtr", "getOutNextOverlapPairsPtr",
  "computeDeadlockWaitGraph", "getYieldWaitCount", "getNextOverlapCount", "stepClearanceBodies",
  "probeAngle", "probeCos", "probeSin", "probeHypot2", "probeHypot3"
];

const WASM_IMPORTS: WebAssembly.Imports = {
  math: {
    cos: Math.cos,
    sin: Math.sin,
    hypot2: Math.hypot,
    hypot3: Math.hypot
  }
};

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

let embeddedBytesProvider: (() => Uint8Array) | undefined;
let cachedModule: WebAssembly.Module | undefined;
let cachedReadyInstance: WebAssembly.Instance | undefined;
let lastFallbackReason: string | undefined;

/** Registers a lazy embedded `.wasm` byte provider (used by Node and `simfile/wasm`, omitted from `simfile/browser`). */
export const registerEmbeddedWasmProvider = (provider: () => Uint8Array): void => {
  embeddedBytesProvider = provider;
};

/** Returns the most recent reason Wasm core loading or instantiation fell back to JS, if any. */
export const getWasmCoreFallbackReason = (): string | undefined => lastFallbackReason;

const errorDetail = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const validateWasmCoreExports = (
  raw: WebAssembly.Exports
): { ok: true; exports: WebAssembly.Exports & WasmCoreExports } | { ok: false; reason: string } => {
  if (!(raw.memory instanceof WebAssembly.Memory)) {
    return { ok: false, reason: "Wasm module missing exported WebAssembly.Memory" };
  }
  for (const name of REQUIRED_WASM_FUNCTIONS) {
    if (typeof raw[name] !== "function") {
      return { ok: false, reason: `Wasm module missing required export "${name}"` };
    }
  }
  const abi = (raw.abiVersion as () => number)();
  if (abi !== WASM_CORE_ABI_VERSION) {
    return { ok: false, reason: `Wasm ABI version mismatch: got ${abi}, expected ${WASM_CORE_ABI_VERSION}` };
  }
  return { ok: true, exports: raw as WebAssembly.Exports & WasmCoreExports };
};

export const isWasmCoreExports = (raw: WebAssembly.Exports): raw is WebAssembly.Exports & WasmCoreExports =>
  validateWasmCoreExports(raw).ok;

const isArrayBufferLike = (value: unknown): value is ArrayBuffer =>
  value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]";

const isWasmModuleLike = (value: unknown): boolean =>
  value instanceof WebAssembly.Module || Object.prototype.toString.call(value) === "[object WebAssembly.Module]";

const toBufferSource = (bytes: Uint8Array): ArrayBuffer => {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const compileModuleAsync = async (source?: WasmCoreSource): Promise<WebAssembly.Module> => {
  if (isWasmModuleLike(source)) return source as WebAssembly.Module;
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
  if (isArrayBufferLike(source)) return WebAssembly.compile(source);
  if (ArrayBuffer.isView(source)) {
    const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    return WebAssembly.compile(toBufferSource(view));
  }
  if (!embeddedBytesProvider) {
    throw new Error("initWasmCore requires a Wasm source (Response, ArrayBuffer, Uint8Array, or WebAssembly.Module)");
  }
  return WebAssembly.compile(toBufferSource(embeddedBytesProvider()));
};

/**
 * Compiles and pre-instantiates the Wasm core asynchronously.
 * Required on browser main threads (where synchronous compile/instantiate > 4 KB may be rejected)
 * and recommended with `fetch(wasmUrl)` in browsers and Web Workers.
 * Returns `true` when ready, or `false` on fallback (reason via `getWasmCoreFallbackReason()`).
 */
export const initWasmCore = async (source?: WasmCoreSource): Promise<boolean> => {
  if (typeof WebAssembly === "undefined") {
    lastFallbackReason = "WebAssembly is unavailable in this runtime";
    return false;
  }
  try {
    const mod = await compileModuleAsync(source);
    const instance = await WebAssembly.instantiate(mod, WASM_IMPORTS);
    const check = validateWasmCoreExports(instance.exports);
    if (!check.ok) {
      lastFallbackReason = check.reason;
      return false;
    }
    cachedModule = mod;
    cachedReadyInstance = instance;
    lastFallbackReason = undefined;
    return true;
  } catch (error) {
    lastFallbackReason = `Wasm initialization failed: ${errorDetail(error)}`;
    return false;
  }
};

export interface WasmCoreInstanceResult {
  readonly exports?: WasmCoreExports;
  readonly fallbackReason?: string;
}

/**
 * Instantiates a fresh isolated Wasm core instance synchronously, returning an explicit
 * `fallbackReason` when WebAssembly is unavailable, uninitialized, or blocked.
 */
export const createWasmCoreInstanceDetailed = (): WasmCoreInstanceResult => {
  if (typeof WebAssembly === "undefined") {
    lastFallbackReason = "WebAssembly is unavailable in this runtime";
    return { fallbackReason: lastFallbackReason };
  }
  if (cachedReadyInstance) {
    const instance = cachedReadyInstance;
    cachedReadyInstance = undefined;
    const check = validateWasmCoreExports(instance.exports);
    if (check.ok) {
      lastFallbackReason = undefined;
      return { exports: check.exports };
    }
    lastFallbackReason = check.reason;
    return { fallbackReason: check.reason };
  }
  if (!cachedModule) {
    if (!embeddedBytesProvider) {
      lastFallbackReason =
        "Wasm core is not initialized; call await initWasmCore(source) before enabling wasmCore";
      return { fallbackReason: lastFallbackReason };
    }
    try {
      cachedModule = new WebAssembly.Module(toBufferSource(embeddedBytesProvider()));
    } catch (error) {
      lastFallbackReason =
        `synchronous WebAssembly.Module compilation failed (call await initWasmCore(source) on browser main thread): ${errorDetail(error)}`;
      return { fallbackReason: lastFallbackReason };
    }
  }
  try {
    const instance = new WebAssembly.Instance(cachedModule, WASM_IMPORTS);
    const check = validateWasmCoreExports(instance.exports);
    if (!check.ok) {
      lastFallbackReason = check.reason;
      return { fallbackReason: check.reason };
    }
    lastFallbackReason = undefined;
    return { exports: check.exports };
  } catch (error) {
    lastFallbackReason =
      `synchronous WebAssembly.Instance creation failed (call await initWasmCore(source) or run in a Web Worker): ${errorDetail(error)}`;
    return { fallbackReason: lastFallbackReason };
  }
};

/**
 * Instantiates a fresh isolated Wasm core instance synchronously.
 * Returns `undefined` on fallback; inspect `getWasmCoreFallbackReason()` for the cause.
 */
export const createWasmCoreInstance = (): WasmCoreExports | undefined =>
  createWasmCoreInstanceDetailed().exports;

/** Clears the cached compiled module and fallback state (for tests verifying external `.wasm` loads and fallback). */
export const resetWasmCoreCache = (): void => {
  cachedModule = undefined;
  cachedReadyInstance = undefined;
  lastFallbackReason = undefined;
};
