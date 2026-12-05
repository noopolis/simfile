import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SeedMark } from "./SeedMark.js";

const css = readFileSync(new URL("../styles-mark.css", import.meta.url), "utf8");

describe("SeedMark", () => {
  it("is the still mark unless running", () => {
    assert.doesNotMatch(renderToStaticMarkup(createElement(SeedMark)), /is-running/u);
    assert.match(renderToStaticMarkup(createElement(SeedMark, { running: true })), /is-running/u);
  });

  it("reduced motion yields the static mark", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    assert.match(block, /\.seed-mark \*\s*\{\s*animation: none !important/u);
    assert.match(block, /\.sm-stem \{ opacity: 1 !important/u);
    assert.match(block, /\.sm-dot, \.seed-mark \.sm-pulse \{ opacity: 0 !important/u);
  });

  it("animates with transform and opacity only", () => {
    const keyframes = css.match(/@keyframes[^{]+\{(?:[^{}]|\{[^}]*\})*\}/gu) ?? [];
    assert.equal(keyframes.length, 5);
    for (const frame of keyframes) {
      assert.doesNotMatch(frame.replace(/@keyframes [\w-]+/u, ""), /\b(?!opacity|transform)[a-z-]+\s*:/u);
    }
  });
});
