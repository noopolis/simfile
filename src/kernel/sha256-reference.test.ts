import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sha256Bytes as fastBytes, sha256Hex as fastHex, sha256Words, utf8Bytes as fastUtf8 } from "./sha256.js";
import { drawUnitForKey, drawUniform } from "./stochastic.js";

// The implementation as it stood before hashing reused its buffers (simfile b74b148), frozen as the reference
// every draw must still match bit for bit.
const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const INITIAL_STATE = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
] as const;

const BLOCK_BYTES = 64;
const HEX = "0123456789abcdef";

const rotateRight = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

const ENCODER = new TextEncoder();

const utf8Bytes = (text: string): Uint8Array => ENCODER.encode(text);

const padMessage = (message: Uint8Array): Uint8Array => {
  const paddedLength = Math.ceil((message.length + 9) / BLOCK_BYTES) * BLOCK_BYTES;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = message.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 2 ** 32), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  return padded;
};

const compressBlock = (state: Uint32Array, schedule: Uint32Array, view: DataView, offset: number): void => {
  for (let index = 0; index < 16; index += 1) {
    schedule[index] = view.getUint32(offset + index * 4, false);
  }
  for (let index = 16; index < 64; index += 1) {
    const w15 = schedule[index - 15]!;
    const w2 = schedule[index - 2]!;
    const sigma0 = rotateRight(w15, 7) ^ rotateRight(w15, 18) ^ (w15 >>> 3);
    const sigma1 = rotateRight(w2, 17) ^ rotateRight(w2, 19) ^ (w2 >>> 10);
    schedule[index] = (schedule[index - 16]! + sigma0 + schedule[index - 7]! + sigma1) >>> 0;
  }

  let a = state[0]!, b = state[1]!, c = state[2]!, d = state[3]!, e = state[4]!, f = state[5]!, g = state[6]!, h = state[7]!;
  for (let index = 0; index < 64; index += 1) {
    const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
    const choice = (e & f) ^ (~e & g);
    const temp1 = (h + sum1 + choice + ROUND_CONSTANTS[index]! + schedule[index]!) >>> 0;
    const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
    const majority = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (sum0 + majority) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  state[0] = (state[0]! + a) >>> 0;
  state[1] = (state[1]! + b) >>> 0;
  state[2] = (state[2]! + c) >>> 0;
  state[3] = (state[3]! + d) >>> 0;
  state[4] = (state[4]! + e) >>> 0;
  state[5] = (state[5]! + f) >>> 0;
  state[6] = (state[6]! + g) >>> 0;
  state[7] = (state[7]! + h) >>> 0;
};

// One schedule serves every digest: hashing is synchronous and never re-entered.
const SCHEDULE = new Uint32Array(64);

/** Returns the 32-byte SHA-256 digest of raw bytes. */
const sha256Bytes = (message: Uint8Array): Uint8Array => {
  const padded = padMessage(message);
  const view = new DataView(padded.buffer);
  const state = new Uint32Array(INITIAL_STATE);
  for (let offset = 0; offset < padded.length; offset += BLOCK_BYTES) {
    compressBlock(state, SCHEDULE, view, offset);
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  for (let index = 0; index < 8; index += 1) {
    digestView.setUint32(index * 4, state[index]!, false);
  }
  return digest;
};

/** Returns the lowercase hex SHA-256 digest of a string's UTF-8 bytes. */
const sha256Hex = (text: string): string => {
  let hex = "";
  for (const byte of sha256Bytes(utf8Bytes(text))) {
    hex += HEX[byte >>> 4]! + HEX[byte & 0x0f]!;
  }
  return hex;
};

const TWO_POW_53 = 2 ** 53;
const referenceUnit = (input: string): number => {
  const digest = sha256Bytes(utf8Bytes(input));
  const leading = new DataView(digest.buffer, digest.byteOffset, digest.byteLength).getBigUint64(0, false);
  return Number(leading >> 11n) / TWO_POW_53;
};

// A fixed stream of keys: draw-shaped keys, every padding boundary, multi-byte, astral and lone-surrogate text.
const keys = (): string[] => {
  const out: string[] = [];
  let state = 0x9e3779b9;
  const next = (): number => (state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0);
  const alphabet = ["a", "Z", "0", ":", "-", ".", "é", "☂", "天", "🌧", "\ud800", "\udfff", "\u0000", "\u007f", "\u0080", "\u07ff", "\u0800"];
  for (let length = 0; length <= 300; length += 1) out.push("k".repeat(length));
  for (let i = 0; i < 4000; i += 1) {
    const length = next() % 140;
    let text = "";
    for (let j = 0; j < length; j += 1) text += alphabet[next() % alphabet.length];
    out.push(text, `paris-centre:goal:residents.${next() % 920000}:work:${next() % 7}:${i}`);
  }
  out.push("x".repeat(70_000));
  return out;
};

describe("sha256 against the frozen reference", () => {
  it("returns the reference digest bytes, hex and words for every key, in any order", () => {
    const all = keys();
    for (const key of [...all, ...all.reverse()]) {
      const expected = sha256Bytes(utf8Bytes(key));
      assert.deepEqual(fastBytes(fastUtf8(key)), expected, JSON.stringify(key.slice(0, 40)));
      assert.equal(fastHex(key), sha256Hex(key));
      const words = sha256Words(key);
      const view = new DataView(expected.buffer);
      for (let i = 0; i < 8; i += 1) assert.equal(words[i], view.getUint32(i * 4, false));
    }
  });

  it("draws the reference unit values, so every seeded stream is unchanged", () => {
    for (const key of keys()) assert.equal(drawUnitForKey(key), referenceUnit(key), JSON.stringify(key.slice(0, 40)));
    for (let tick = 0; tick < 200; tick += 1) {
      assert.equal(drawUniform({ runSeed: " seed ", generatorId: "g", tick, drawIndex: tick % 3, min: -2, max: 5 }),
        -2 + 7 * referenceUnit(`seed:g:${tick}:${tick % 3}`));
    }
  });
});
