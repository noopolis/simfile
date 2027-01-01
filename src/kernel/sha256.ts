/**
 * Synchronous, dependency-free SHA-256 (FIPS 180-4). The deterministic draw
 * and digest helpers use this one implementation in every host, so a browser
 * bundle and the Node CLI derive byte-identical values without `node:crypto`.
 *
 * Every seeded draw hashes a short key, so hashing reuses one message buffer,
 * one schedule and one state, and encodes text straight into the buffer.
 */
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

const INITIAL_STATE = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

const BLOCK_BYTES = 64;
const HEX = "0123456789abcdef";

const ENCODER = new TextEncoder();

/** Encodes a string as well-formed UTF-8, matching Node's `Buffer.from(text, "utf8")`. */
export const utf8Bytes = (text: string): Uint8Array => ENCODER.encode(text);

// Hashing is synchronous and never re-entered, so one buffer, schedule and state serve every digest.
let buffer = new Uint8Array(4 * BLOCK_BYTES);
const SCHEDULE = new Uint32Array(64);
const STATE = new Uint32Array(8);

/** Room for `bytes` message bytes plus padding; returns the padded length. */
const reserve = (bytes: number): number => {
  const padded = Math.ceil((bytes + 9) / BLOCK_BYTES) * BLOCK_BYTES;
  if (buffer.length < padded) buffer = new Uint8Array(Math.max(padded, buffer.length * 2));
  return padded;
};

/** Runs the compression function over the 64-byte blocks of `bytes` from `offset` to `end`, updating `state`. */
const compress = (state: Uint32Array, bytes: Uint8Array, offset: number, end: number): void => {
  const w = SCHEDULE, k = ROUND_CONSTANTS;
  for (let block = offset; block < end; block += BLOCK_BYTES) {
    for (let i = 0, at = block; i < 16; i += 1, at += 4) {
      w[i] = (bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!, w2 = w[i - 2]!;
      const sigma0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const sigma1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = w[i - 16]! + sigma0 + w[i - 7]! + sigma1;
    }
    let a = state[0]!, b = state[1]!, c = state[2]!, d = state[3]!, e = state[4]!, f = state[5]!, g = state[6]!, h = state[7]!;
    for (let i = 0; i < 64; i += 1) {
      const sum1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const temp1 = (h + sum1 + ((e & f) ^ (~e & g)) + k[i]! + w[i]!) | 0;
      const sum0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const temp2 = (sum0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    state[0] = state[0]! + a; state[1] = state[1]! + b; state[2] = state[2]! + c; state[3] = state[3]! + d;
    state[4] = state[4]! + e; state[5] = state[5]! + f; state[6] = state[6]! + g; state[7] = state[7]! + h;
  }
};

/** Writes the padding for a `total`-byte message after the `length` bytes at the start of `bytes`; returns the padded length. */
const pad = (bytes: Uint8Array, length: number, total: number): number => {
  const padded = Math.ceil((length + 9) / BLOCK_BYTES) * BLOCK_BYTES;
  bytes[length] = 0x80;
  bytes.fill(0, length + 1, padded - 8);
  const high = Math.floor(total / 0x20000000), low = (total * 8) >>> 0;
  bytes[padded - 8] = high >>> 24; bytes[padded - 7] = high >>> 16; bytes[padded - 6] = high >>> 8; bytes[padded - 5] = high;
  bytes[padded - 4] = low >>> 24; bytes[padded - 3] = low >>> 16; bytes[padded - 2] = low >>> 8; bytes[padded - 1] = low;
  return padded;
};

/** Pads the `length` message bytes already in the buffer, hashes them, and leaves the digest words in STATE. */
const digestBuffer = (length: number, padded: number): void => {
  pad(buffer, length, length);
  STATE.set(INITIAL_STATE);
  compress(STATE, buffer, 0, padded);
};

/** Hashes a string's UTF-8 bytes and returns the eight digest words; the array is reused by the next digest. */
export const sha256Words = (text: string): Uint32Array => {
  // UTF-8 takes at most three bytes per UTF-16 unit.
  reserve(text.length * 3);
  const { written } = ENCODER.encodeInto(text, buffer);
  digestBuffer(written, Math.ceil((written + 9) / BLOCK_BYTES) * BLOCK_BYTES);
  return STATE;
};

/** Returns the 32-byte SHA-256 digest of raw bytes. */
export const sha256Bytes = (message: Uint8Array): Uint8Array => {
  const padded = reserve(message.length);
  buffer.set(message);
  digestBuffer(message.length, padded);
  const digest = new Uint8Array(32);
  for (let i = 0; i < 8; i += 1) {
    const word = STATE[i]!;
    digest[i * 4] = word >>> 24; digest[i * 4 + 1] = word >>> 16; digest[i * 4 + 2] = word >>> 8; digest[i * 4 + 3] = word;
  }
  return digest;
};

const hexOf = (words: Uint32Array): string => {
  let hex = "";
  for (let i = 0; i < 8; i += 1) {
    const word = words[i]!;
    for (let shift = 28; shift >= 0; shift -= 4) hex += HEX[(word >>> shift) & 0x0f]!;
  }
  return hex;
};

/** Returns the lowercase hex SHA-256 digest of a string's UTF-8 bytes. */
export const sha256Hex = (text: string): string => hexOf(sha256Words(text));

/** A SHA-256 over text given in pieces: the digest of their concatenated UTF-8 bytes, holding one block at a time. */
export interface Sha256Stream {
  update(text: string): void;
  /** The lowercase hex digest; the stream takes no more text after it. */
  hex(): string;
}

export const createSha256 = (): Sha256Stream => {
  const state = new Uint32Array(INITIAL_STATE);
  let pending = new Uint8Array(0), total = 0, done = false;
  return {
    update(text) {
      if (done) throw new Error("sha256 stream already digested");
      const bytes = ENCODER.encode(text);
      total += bytes.length;
      const joined = new Uint8Array(pending.length + bytes.length);
      joined.set(pending);
      joined.set(bytes, pending.length);
      const whole = joined.length - (joined.length % BLOCK_BYTES);
      compress(state, joined, 0, whole);
      pending = joined.slice(whole);
    },
    hex() {
      if (done) throw new Error("sha256 stream already digested");
      done = true;
      const tail = new Uint8Array(2 * BLOCK_BYTES);
      tail.set(pending);
      compress(state, tail, 0, pad(tail, pending.length, total));
      return hexOf(state);
    }
  };
};
