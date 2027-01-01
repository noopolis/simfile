import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { createSha256, sha256Bytes, sha256Hex, utf8Bytes } from "./sha256.js";

const nodeHex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

describe("sha256", () => {
  it("matches the published FIPS 180-4 vectors", () => {
    assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
  });

  it("digests text given in pieces as the one-shot digest of the whole", () => {
    const text = "line é ünïcode 🚋 ".repeat(40);
    const points = [...text];
    for (const size of [1, 7, 63, 64, 65, 200, points.length]) {
      const stream = createSha256();
      for (let at = 0; at < points.length; at += size) stream.update(points.slice(at, at + size).join(""));
      assert.equal(stream.hex(), nodeHex(text), `pieces of ${size}`);
    }
    assert.equal(createSha256().hex(), nodeHex(""));
  });

  it("matches node:crypto across every padding boundary", () => {
    for (let length = 0; length <= 200; length += 1) {
      const text = "x".repeat(length);
      assert.equal(sha256Hex(text), nodeHex(text), `length ${length}`);
    }
  });

  it("matches node:crypto for multi-byte and astral text", () => {
    for (const text of ["newsroom:weather-front:12:0", "señal ☂ 天気 🌧️", "\u0000￿", "a".repeat(10_000)]) {
      assert.equal(sha256Hex(text), nodeHex(text));
    }
  });

  it("returns the raw digest bytes node:crypto returns", () => {
    const expected = createHash("sha256").update("seed:generator:3:0", "utf8").digest();
    assert.deepEqual([...sha256Bytes(utf8Bytes("seed:generator:3:0"))], [...expected]);
  });
});
