export {
  EMBEDDED_WASM_BYTES,
  EMBEDDED_WASM_SHA256,
  getEmbeddedWasmBytes,
} from "./register-embedded.js";
export {
  WASM_CORE_ABI_VERSION,
  createWasmCoreInstance,
  createWasmCoreInstanceDetailed,
  decodeBase64Bytes,
  getWasmCoreFallbackReason,
  initWasmCore,
  isWasmCoreExports,
  resetWasmCoreCache,
  type WasmCoreExports,
  type WasmCoreInstanceResult,
  type WasmCoreSource,
} from "./loader.js";
export {
  WasmClearanceBridge,
  type WasmActiveBodyEntry,
  type WasmClearanceBody,
  type WasmClearanceTrip,
} from "./clearance-bridge.js";
