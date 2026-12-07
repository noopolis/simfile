# Wasm Core (AssemblyScript)

This folder holds the freestanding WebAssembly simulation kernel compiled by
AssemblyScript (`asc`) into `dist/wasm/simfile-core.wasm`.

## Files

- `tsconfig.json` configures AssemblyScript typechecking for `src/*.ts`.
- `src/arena.ts` implements three disjoint slab arenas (`forecast`, `slice`,
  `temp`) over one `u64`-bounds-checked linear-memory pool that returns `-1`
  and sets `memoryError` on overflow or OOM instead of trapping.
- `src/memory.ts` defines the linear-memory Struct-of-Arrays (SoA) layout and
  persistent path arena.
- `src/math.ts` implements `angleDiff` and scalar `math.sin`, `math.cos`,
  `math.hypot2`, and `math.hypot3` host imports.
- `src/course.ts` implements `upperBound`, `poseOnCourse`, `samePoseVals`,
  `courseHorizon`, and `courseSweep`.
- `src/geometry.ts` implements monotone-chain convex `hull`, `sweptEnvelope`,
  `sweptEnvelopes`, AABB pre-checks, and separating-axis `overlaps`.
- `src/forecast.ts` implements `approachingBody` lookahead caching.
- `src/yield.ts` implements `yieldingBodies` and slice-0 deadlock edge
  computation.
- `src/broadphase.ts` implements the uniform-grid broad phase both all-pairs
  loops sit behind (the yield pass and the slice sweep's occupancy check), the
  counterpart of `src/runtime/clearance-grid.ts`: it only drops pairs whose
  bounds cannot overlap, so results stay byte-identical.
- `src/clearance.ts` implements the 48-slice `ClearanceWorld.advanceBodies`
  sweep and `stepRoadBackOff`.
- `src/index.ts` exports the language-agnostic scalar C-style ABI consumed by
  `src/wasm/` (compatible with a later Rust swap).

## Rules

- Compile with `--runtime stub --optimizeLevel 3 --noAssert`: zero Wasm GC and
  zero generated JS glue.
- Keep all source files under 400 lines.
- Preserve strict IEEE 754 `f64` operation order matching the JS reference path.
- Keep host imports to scalar math. All simulation state passes through
  exported linear memory.
