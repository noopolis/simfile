import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { seedMarkSvg } from './seedMark.ts';

const css = readFileSync(new URL('../styles/seed-mark.css', import.meta.url), 'utf8');

describe('seedMarkSvg', () => {
  it('is the still mark unless running', () => {
    assert.doesNotMatch(seedMarkSvg(), /is-running/);
    assert.match(seedMarkSvg({ running: true }), /is-running/);
  });

  it('reduced motion yields the static mark', () => {
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    assert.match(block, /\.seed-mark \*\s*\{\s*animation: none !important/);
    assert.match(block, /\.sm-stem \{ opacity: 1 !important/);
    assert.match(block, /\.sm-dot, \.seed-mark \.sm-pulse \{ opacity: 0 !important/);
  });

  it('animates with transform and opacity only', () => {
    const frames = css.match(/@keyframes[^{]+\{(?:[^{}]|\{[^}]*\})*\}/g) ?? [];
    assert.equal(frames.length, 5);
    for (const frame of frames) assert.doesNotMatch(frame.replace(/@keyframes [\w-]+/, ''), /\b(?!opacity|transform)[a-z-]+\s*:/);
  });
});
