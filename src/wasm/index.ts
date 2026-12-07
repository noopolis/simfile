export {
  WASM_CORE_ABI_VERSION,
  EMBEDDED_WASM_BYTES,
  EMBEDDED_WASM_SHA256,
  createWasmCoreInstance,
  decodeBase64Bytes,
  getEmbeddedWasmBytes,
  initWasmCore,
  resetWasmCoreCache,
  type WasmCoreExports,
  type WasmCoreSource,
} from "./loader.js";
export {
  WasmClearanceBridge,
  type WasmActiveBodyEntry,
  type WasmClearanceBody,
  type WasmClearanceTrip,
} from "./clearance-bridge.js";
