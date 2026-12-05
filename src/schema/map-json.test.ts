import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findDuplicateKey } from "./map-json.js";

describe("duplicate JSON keys", () => {
  it("finds a key repeated in one object, with the object's path", () => {
    assert.deepEqual(findDuplicateKey(`{"a": [1, {"b": 1}, {"c": {"d": 1, "d": 2}}]}`), { path: ["a", 2, "c"], key: "d" });
  });

  it("compares keys after unescaping", () => {
    assert.deepEqual(findDuplicateKey(`{"a": 1, "\\u0061": 2}`), { path: [], key: "a" });
  });

  it("allows one key in sibling objects and strings that look like keys", () => {
    assert.equal(findDuplicateKey(`{"a": {"k": 1}, "b": {"k": "\\"k\\": 1, \\"k\\":"}, "c": ["k", "k"]}`), undefined);
  });
});
