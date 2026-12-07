# Wasm Core (AssemblyScript)

This folder holds the freestanding WebAssembly simulation kernel compiled by
AssemblyScript (`asc`) into `dist/wasm/simfile-core.wasm`.

## Files

- `tsconfig.json` configures AssemblyScript typechecking for `src/*.ts`.
- `src/memory.ts` defines the linear-memory Struct-of-Arrays (SoA) layout,
  persistent path arena, per-tick forecast arena, and per-slice scratch arena.
- `src/math.ts` provides deterministic IEEE 754 `f64` angle wrapping and scaled
  2D/3D `hypot` helpers matching JS `Number` behavior.
- `src/geometry.ts` implements `poseOnCourse`, `courseSweep`, `courseHorizon`,
  `samePose`, monotone-chain convex `hull`, `sweptEnvelope`, `sweptEnvelopes`,
  and separating-axis `overlaps` / `overlapsAny` over linear memory.
- `src/clearance.ts` implements the 48-slice `ClearanceWorld.advanceBodies`
  sweep, `approachingBody` lookahead caching, `yieldingBodies`, `stepRoadBackOff`,
  and slice-0 deadlock edge computation.
- `src/index.ts` exports the language-agnostic scalar C-style ABI consumed by
  `src/wasm/`.

## Rules

- Compile with `--runtime stub --optimizeLevel 3 --noAssert`: zero Wasm GC and
  zero generated JS glue.
- Keep all source files under 400 lines.
- Preserve strict IEEE 754 `f64` operation order matching the JS reference path.
- Never import Node APIs or external JS helpers; all state passes through
  exported linear memory.
