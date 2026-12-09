# Simfile Kernel Utilities

This folder holds deterministic simulation kernel helpers (parsing and RNG math)
with no I/O.

- `duration.ts` parses duration literals used by clock and probe timing.
- `range.ts` parses `lo..hi` range literals.
- `sha256.ts` is the synchronous, dependency-free SHA-256 every host shares.
  It replaces `node:crypto` on the deterministic path so the browser entry and
  the CLI derive identical draws; `sha256.test.ts` pins it to `node:crypto`.
  It reuses one message buffer, schedule and state, since every seeded draw
  hashes a key; `sha256-reference.test.ts` pins its digests and unit draws to
  the frozen implementation it replaced.
- `stochastic.ts` maps `SHA-256(run_seed:generator_id:tick:draw_index)` to a
  deterministic uniform sample, and maps that unit draw to the frozen normal
  (inverse CDF) and exponential distributions.

Files are small, pure, and testable. Nothing here may import a Node builtin:
the `simfile/browser` bundle includes this folder.
