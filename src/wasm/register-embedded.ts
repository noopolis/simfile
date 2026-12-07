import { EMBEDDED_WASM_BASE64, EMBEDDED_WASM_BYTES, EMBEDDED_WASM_SHA256 } from "./embedded-binary.js";
import { decodeBase64Bytes, registerEmbeddedWasmProvider } from "./loader.js";

let cachedEmbeddedBytes: Uint8Array | undefined;

/** Lazily decodes the embedded `.wasm` binary bytes (Node / `simfile/wasm` only; never bundled into `simfile/browser`). */
export const getEmbeddedWasmBytes = (): Uint8Array => {
  if (!cachedEmbeddedBytes) {
    cachedEmbeddedBytes = decodeBase64Bytes(EMBEDDED_WASM_BASE64);
  }
  return cachedEmbeddedBytes;
};

registerEmbeddedWasmProvider(getEmbeddedWasmBytes);

export { EMBEDDED_WASM_BYTES, EMBEDDED_WASM_SHA256 };
