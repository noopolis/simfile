# WebAssembly Simulation Core (`WASM_CORE`)

Status: Phase 1 spec and pilot implementation.

This specification defines one shared WebAssembly simulation core for Simfile
that runs identically in the browser (`simfile/browser`, typically inside a Web
Worker) and in Node (`simfile` CLI and `npx noopolis`), with zero user build
step and deterministic fallback to the existing TypeScript engine.

It is grounded in the V8 CPU profiles from `specs/FIDELITY.md` (Section 6) and
the real-scale city study: on city-scale runs with active transit fleets, 50% to
84% of CPU time goes to 48-slice `ClearanceWorld` vehicle sweeps, lookahead
hulls, and crossing yield checks, plus 10% to 25% to V8 garbage collection from
short-lived geometry allocations.

---

## 1. Goals and Non-Goals

Goals:

- Run one `.wasm` binary in both browser Web Workers and Node 22+ without any
  bundler plugins or user-side compilation step.
- Eliminate per-tick JS object allocations in the hottest spatial inner loops
  using flat Struct-of-Arrays (SoA) buffers in Wasm linear memory.
- Keep small and CPU-simulated worlds byte-identical between JS and Wasm
  (ledger, report, telemetry, and viewer trace).
- Default the Wasm core **off** behind an explicit opt-in flag while proving
  correctness and measuring real speedups in Node and headless Chrome.
- Keep `src/runtime/` and `src/browser/` free of Node builtins and timers.

Non-goals for Phase 1:

- Moving `GoalEngine`, `RoutePlanner`, `FootTraffic`, or YAML parsing to Wasm.
- Adding WebGPU/CUDA compute shaders (those belong to later phases and use
  record-and-replay rather than cross-GPU bit identity).
- Changing the Simfile YAML schema or `simfile_version`.

---

## 2. Language and Toolchain Decision

### Decision

Use **AssemblyScript** (`assemblyscript`, pinned exact version in
`devDependencies`) compiled with `--runtime stub --optimizeLevel 3 --noAssert`,
exposing a **plain, language-agnostic linear-memory C-style ABI** (numeric
`i32`/`f64` exports plus exported `WebAssembly.Memory`, with no JS loader glue
and no `wasm-bindgen`).

### Rationale

| Criterion | AssemblyScript (`--runtime stub`) | Rust (`wasm32-unknown-unknown`, no bindgen) | C / C++ (`wasm32-clang` / Emscripten) |
|---|---|---|---|
| CI & contributor setup | Pure Node 22 `devDependency`; zero extra system tools in `test.yml` / `publish.yml` | Requires `rustup`, `rustc`, `wasm32-unknown-unknown` target in CI and every dev machine | Requires LLVM/Emscripten native toolchain in CI and every dev machine |
| Rebuild from source in CI | Yes, on every `npm run build` (< 1 s) | Only if CI installs Rust or repo checks in an unverified binary | Only if CI installs LLVM/Emscripten or repo checks in a binary |
| Runtime npm dependencies | Zero (`devDependency` only) | Zero | Zero (if `-nostdlib`), or heavy Emscripten JS glue |
| Generated JS glue | Zero (raw `WebAssembly.Instance`) | Zero (if no `wasm-bindgen`) | Zero (`-nostdlib`) or large glue (`emcc`) |
| Linear-memory SoA & SIMD | Native `load<f64>`/`store<f64>` + `v128` SIMD, zero GC with `--runtime stub` | Best-in-class LLVM codegen + `v128` SIMD | Strong LLVM codegen + `v128` SIMD, manual pointer safety |
| Codebase fit | Strict TypeScript subset readable by all Simfile contributors | Separate language and build graph | Manual memory management, highest bug risk |

Key reasons for this choice:

1. **No unverified checked-in binaries**: Simfile's CI (`test.yml` and
   `publish.yml`) runs on standard Node 22 runners. AssemblyScript rebuilds
   `dist/wasm/simfile-core.wasm` from `wasm/src/` on every `npm run build` with
   zero external toolchains and zero runtime dependencies (`npm audit --omit=dev`
   is unaffected, and `simfile/browser` retains its `["yaml", "zod"]` package
   closure).
2. **No `wasm-bindgen` or loader glue**: `simfile/browser` must bundle cleanly
   with esbuild and run in a minimal browser-like realm with no `process`,
   `Buffer`, `require`, `fetch`, or `import()`. A raw `WebAssembly.Instance`
   over exported linear memory satisfies this with zero glue overhead.
3. **Clean upgrade path to Rust**: Because the binary ABI is strictly scalar
   `i32`/`f64` exports over flat linear memory, swapping the `.wasm` compiler
   from AssemblyScript to Rust (`wasm32-unknown-unknown`, `panic = "abort"`,
   no `wasm-bindgen`) in Phase 3 or 4 requires **zero** changes to the JS host
   wrapper, npm package layout, or consumer API if Binaryen codegen ever lags
   LLVM on 100k-entity SIMD flow solvers.

---

## 3. Pilot Loop Selection (Measured Profile)

V8 CPU profiling (`node --cpu-prof`) on Simfile's 5,000-member benchmarks on
Apple silicon (Node 22):

| Benchmark fixture (5,000 members) | Ticks | Mean ms/tick | Hottest subsystem | Share of CPU |
|---|---:|---:|---|---:|
| Multi-service settlement (18 bodies, 13 lines, 60 named, `5s/tick`) | 2,000 | 11.10 ms | `ClearanceWorld.advanceBodies` (`yieldingBodies` 71.7%, `approachingBody` 66.9%, `sweptEnvelope` 57.2%, `hull` 34.7%) + V8 GC (10.3%) | **83.8% + 10.3% GC** |
| `crowdDetailWorld(5000)` (0 bodies, `foot_spacing: 0.65`, `1m/tick`) | 1,440 | 0.86 ms | `GoalEngine.decide` (27.3%), `footMotion` (10.8%), `transitFor` (9.3%) | 0% bodies (already < 1 ms/tick) |
| `movementProfilesBenchmarkWorld(5000)` (0 bodies, 3 profiles, `1m/tick`) | 1,440 | 0.85 ms | `ClearanceWorld.advance` (30.0%), `GoalEngine.decide` (22.1%), `footMotion` (11.4%) | 0% bodies (already < 1 ms/tick) |

This matches `STUDY.md` Sections 2 to 4 and `specs/FIDELITY.md` Section 6:
`foot_detail: adaptive` already holds body-free 5,000-member runs under
1 ms/tick, while adding real transit fleets (18 to 520 vehicles) drives tick
cost to 11 to 68 ms/tick, dominated by the 48-slice `ClearanceWorld.advanceBodies`
sweep, lookahead hull construction, crossing yield checks, and the resulting
garbage collection.

**Phase 1 pilot target**: move the entire 48-slice `ClearanceWorld.advanceBodies`
hot loop (including `approachingBody`, `yieldingBodies`, `sweptEnvelope`,
convex `hull`, SAT `overlaps`, `courseHorizon`, `courseSweep`, `poseOnCourse`,
`stepRoadBackOff`, and slice-0 deadlock wait-graph geometry) into the Wasm core.

---

## 4. Linear Memory Layout (Struct of Arrays)

All per-tick working data lives in one exported `WebAssembly.Memory` divided
into aligned 8-byte regions managed by the Wasm module. The JS host obtains
typed-array views (`Float64Array`, `Int32Array`, `Uint8Array`) from fixed byte
offsets returned by Wasm export getters and refreshes views only if
`memory.buffer` detaches after growth.

### Regions

1. **Path Arena (persistent across ticks)**:
   - Flat `f64` array storing `[progress, x, y, z, heading]` (5 doubles = 40 B
     per station) for each registered `ClearanceCourse`.
   - JS freezes each `ClearanceCourse` (and its station tuples) on first
     registration and caches it in a `WeakMap<ClearanceCourse, { offset, length }>`
     so each course is copied into Wasm linear memory once and referenced by
     integer `(offset, length)` on every subsequent tick (zero per-tick path
     copying).
   - Before growing `capPathFloats`, `packBodies` sums the unique active courses
     for the tick: if dead paths from finished journeys or detours fill the
     arena while active courses still fit, `resetPaths()` compacts the arena in
     place without ratcheting capacity; otherwise `configure()` grows directly
     to the next power-of-two capacity in one step (no retry loops).

2. **Per-Body Input SoA (fixed capacity `maxBodies`, active bodies packed at `0 .. activeCount - 1`, stationary bodies at `activeCount .. totalCount - 1`)**:
   - `posX[M]`, `posY[M]`, `posZ[M]`, `heading[M]` (`f64`): body pose at tick start.
   - `sizeL[M]`, `sizeW[M]`, `sizeH[M]` (`f64`): body dimensions.
   - `progressSteps[A]`, `totalSteps[A]`, `stopAt[A]` (`f64`; `-1` means no stop limit).
   - `yieldPriority[A]` (`f64`), `deadlockRole[A]` (`i32`: `0=none, 1=winner, 2=loser`),
     `deadlockSqueeze[A]` (`i32`: `0|1`).
   - `pathOffset[A]`, `pathLen[A]` (`i32`): station range in the Path Arena.
   - `partnerOffset[A]`, `partnerCount[A]` (`i32`) + flat `partnerIds[P]` (`i32`):
     deadlock partner indices into `0 .. totalCount - 1`.

3. **Per-Tick Output SoA**:
   - `outPosX[A]`, `outPosY[A]`, `outPosZ[A]`, `outHeading[A]` (`f64`): final pose after slice 47.
   - `outProgressSteps[A]` (`f64`): final progress steps after slice 47.
   - `outWaiting[A]` (`i32`: `0|1`): final waiting flag on slice 47.
   - `outMoved[A]` (`i32`: `0|1`): `1` if `at` updated on any slice (controls `body.trail` emission).
   - `outTrail[A * slices * 4]` (`f64`): pose `[x, y, z, heading]` recorded after each slice `0 .. slices-1`.
   - `outSliceSteps[A * slices]` (`f64`): `progressSteps` after each slice `0 .. slices-1`.
   - `outWaitPairs[maxPairs * 2]` (`i32`): `[waiterIdx, blockerIdx]` pairs returned by
     the slice-0 deadlock edge query when any body is stalled.

4. **Three Disjoint Slab Scratch Arenas (`wasm/src/arena.ts`, zero JS allocation)**:
   - Backed by one `u64`-bounds-checked slab pool above the Path Arena (hard
     ceiling `0x7FFF0000` bytes so all pointers stay positive signed `i32` with
     zero `i32` wraparound). Allocation failure or overflow sets `memoryError`
     and returns `-1` cleanly without trapping (`unreachable()` is never called).
   - `forecast`: per-tick cached `Forecast` passages and persistent hull polygons
     rebuilt only when `progressSteps` changes.
   - `slice`: per-slice `occupied` swept envelopes; `resetSliceScratch()` rewinds
     to slab 0 and reuses already-allocated slabs across all 48 slices.
   - `temp`: LIFO hull and `courseSweep` buffers (`pts`, `lower`, `upper`,
     `polyScratch`, `sweepBuf`, `posesBuf`); `tempMark()` / `tempRewind()`
     reclaims and reuses slabs across arbitrarily long courses (e.g. 10,000+
     waypoints) without spilling into `forecast`.
   - `resetTickScratch()` resets the pool cursor in O(1) at the start of every
     Wasm call while retaining already-grown WebAssembly pages.

### Memory Footprint

For up to `maxBodies = 512` (covering Paris's 520 peak transit vehicles with
dynamic growth beyond 512) and `slices = 48`:

- Input + output SoA buffers: ~1.1 MB.
- Path arena initial reservation: 1 MB (grows dynamically if needed).
- Scratch arena (hulls + forecasts + swept segments): ~4 MB.
- Total initial linear memory: ~6 to 8 MB, zero per-tick GC allocations.

---

## 5. JS to Wasm Boundary Per Tick

For each tick in `ClearanceWorld.advanceBodies`:

1. **Early exits (0 Wasm calls)**:
   - No active bodies (`active.length === 0`): return immediately.
   - Any active body has `trip.foot` (`PrivateFootParty` mid-tick `FootTraffic`
     handoff): fall back cleanly to the JS loop for that tick (refreshing
     `body.footprint` lazily from `body.at`).
2. **Pre-slice navigation & deadlock expiry (JS, once per tick)**:
   - Refresh `navigation` detours and `waitingStopAt` openings for active bodies.
   - Sort `active` by `(departed, id)` and expire finished deadlock timers.
3. **Optional deadlock edge query (0 calls on 99%+ of ticks; 1 call if stalled)**:
   - Only when at least one driving body has `stalledTicks >= 2` (`roadStallTicks`):
     write body inputs and call `computeDeadlockEdges(totalCount, activeCount)`
     which runs slice-0 `approachingBody` + `yieldingBodies` + `nextSwept`
     overlaps in Wasm and writes compact `[waiterIdx, blockerIdx]` pairs to
     `outWaitPairs`.
   - JS runs `resolveRoadDeadlocks` (preserving exact string-ID `seededHash`
     tie-breaking) and re-sorts `active` by `(deadlockRank, departed, id)`.
4. **Main 48-slice sweep (1 Wasm call per tick)**:
   - Write active + stationary body inputs (~108 B per active body; ~2 KB for
     18 vehicles) into the pre-mapped typed arrays.
   - Call `stepBodies(totalCount, activeCount, slicesPerTick)`.
   - Wasm executes all 48 slices (`yieldingBodies`, `approachingBody`,
     `courseSweep`, `sweptEnvelopes`, `overlaps`, `stepRoadBackOff`) with zero
     JS callbacks and zero JS heap allocations.
5. **Post-slice commit (JS, once per tick)**:
   - Copy final `at`, `progressSteps`, `waiting`, `motion` (applying detour
     `reported()` mapping when `trip.navigation?.report` is present), and
     `trail` (only when `outMoved[i] === 1`) back onto each active body.
   - Update rider `TransitState` and arrival/stall bookkeeping identically to JS.

### Future Phase Extensions (Phases 2 to 4)

The same linear-memory module will grow additively without breaking Phase 1
exports:

- **Phase 2**: `FootSpace` spatial grid hash + `FootTraffic` 48-slice walker
  sweeps inside sensing AOI bubbles.
- **Phase 3**: Macroscopic link-node flow solver (CTM / BPR speed curves) and
  Wasm SIMD (`v128`) batch updates for 100k+ unsensed group flows.
- **Phase 4**: Event-driven `WakeQueue` + coarse mesoscopic link-exit queue
  stepping inside Wasm so multi-hour jumps cross JS once per span.

---

## 6. Package Distribution (Browser and Node Without a User Build Step)

Consumers installing `simfile` from npm never run AssemblyScript or compile
Wasm:

1. **Build step (`npm run build`)**:
   - Runs `npm run build:wasm` before `tsc`.
   - `scripts/build-wasm.ts` invokes `asc` to emit `dist/wasm/simfile-core.wasm`
     and writes `src/wasm/embedded-binary.ts` containing the base64-encoded
     bytes and SHA-256 hex digest of `dist/wasm/simfile-core.wasm` (compiled by
     `tsc` into `dist/wasm/embedded-binary.js`).
2. **npm package contents (`package.json`)**:
   - `"files"` already ships `"dist"`, which includes `dist/wasm/simfile-core.wasm`
     and `dist/wasm/*.js`.
   - `"exports"` exposes `"./wasm/simfile-core.wasm": "./dist/wasm/simfile-core.wasm"`
     so bundlers (Vite, esbuild, webpack) and Node callers can also resolve the
     standalone `.wasm` asset directly.
3. **Loading in Node and Browser**:
   - **Browser (`simfile/browser`, recommended everywhere)**:
     - The Phase 1 `.wasm` binary is ~17 KB, which exceeds the 4 KB synchronous
       `new WebAssembly.Module` / `new WebAssembly.Instance` main-thread limit
       enforced by WebKit/Safari and strict browser main-thread checks.
     - `simfile/browser` exports `initWasmCore(source)` and
       `getWasmCoreFallbackReason()` directly, and intentionally does **not**
       bundle `src/wasm/embedded-binary.ts` so the default (`wasmCore: false`)
       browser bundle pays zero base64 payload overhead.
     - Browser main-thread and Web Worker callers pre-warm asynchronously via
       `await initWasmCore(await fetch(wasmUrl))` (accepting `Response`,
       `ArrayBuffer`, `Uint8Array`, or `WebAssembly.Module`), which compiles
       and pre-instantiates the first instance asynchronously before
       `createBrowserWorld(source, { ..., wasmCore: true })` runs.
     - Calling `createBrowserWorld(..., { wasmCore: true })` in `simfile/browser`
       without prior `initWasmCore(source)` never crashes: it falls back cleanly
       to JS and exposes the reason on `session.wasmCoreFallbackReason` and
       `getWasmCoreFallbackReason()`.
   - **Node (`simfile` CLI, `runSimfileTrace`, and `simfile/wasm`)**:
     - `src/wasm/register-embedded.ts` lazily decodes `embedded-binary.ts` and
       registers it for zero-config synchronous startup in Node CLI
       (`simfile run --wasm-core`) and `runSimfileTrace(..., { wasmCore: true })`.
     - Node callers can also load `dist/wasm/simfile-core.wasm` directly via
       `await initWasmCore(bytes)` (verified in `tools/verify-package-closure.ts`).
4. **Package closure verification**:
   - `tools/verify-package-closure.ts` asserts `dist/wasm/simfile-core.wasm` is
     present in the packed tarball and instantiates cleanly from an isolated
     npm install.

---

## 7. Determinism Rules

1. **Strict IEEE 754 `f64` arithmetic**:
   - All spatial coordinates, progress fractions, angles, hull cross products,
     and separating-axis tolerances use `f64` (never `f32`), matching JS
     `Number`.
   - Operations preserve JS evaluation order: `angle(a, b)` uses exact
     `(b - a) % (2 * Math.PI)` wrapping; `hull(points)` uses deterministic
     `(x, z)` sorting and `cross <= 0` popping; `overlaps` checks AABB bounds
     followed by `separatingEdge(a, b)` then `separatingEdge(b, a)`.
2. **Bit-identical math (`angleDiff`, `hypot2`, `hypot3`, `cos`, `sin`)**:
   - `hypot2` and `hypot3` inside `wasm/src/math.ts` port V8's exact
     max-scaled compensated summation algorithm (`src/builtins/math.tq`) in pure
     `f64` with full IEEE 754 `Infinity` / `NaN` / `-0` / subnormal semantics,
     matching V8 `Math.hypot` bit-for-bit across all platforms.
   - `sin` and `cos` are imported from the host environment as two scalar
     `f64 -> f64` imports (`math.sin` -> `Math.sin`, `math.cos` -> `Math.cos`).
     Because Node 22 / V8 compiles `src/base/ieee754.cc` with hardware FMA
     contraction on macOS arm64 vs non-FMA on Linux x86_64 (and JSC /
     SpiderMonkey use distinct libm/fdlibm builds), no static pure-Wasm trig
     polynomial can be bit-identical to host `Math.sin`/`Math.cos` across every
     CPU and JS engine. Importing host `Math.sin`/`Math.cos` guarantees 0-ULP
     bit-identity between JS and Wasm on every platform while staying compatible
     with a future Rust `extern "C"` swap; AABB pre-filtering before crossing
     `cos` checks and same-heading caching inside `writeSweptEnvelope` keep call
     overhead negligible.
   - Verified with a 2,500,000-sample differential test (`src/wasm/math-determinism.test.ts`)
     covering subnormals, `MAX_VALUE`, `-0`, `NaN`, `Infinity`, multiples of pi,
     and the `hypot3(17.39, 34.410000000000004, 9.23)` rounding boundary.
   - Every 0.1/0.2 compatibility example (`small-town`, `apron`, `ants`, 500
     ticks), `clearance-world`, `clearance-deadlock`, the equivalence matrix,
     and the 2,000-tick randomized fuzz world are gated to produce
     **byte-identical** outputs under JS vs Wasm.
3. **Replay-by-recording for future non-deterministic backends**:
   - Small and CPU-simulated runs (JS and Wasm CPU) guarantee bit-identical
     recomputation from `(source, seed, acts)`.
   - Future large-scale GPU backends (WebGPU / CUDA `f32` parallel reductions)
     may diverge in floating-point tie-breaking across GPU vendors. Per the
     ecosystem replay-by-recording decision (`STUDY.md` Section 3), GPU runs
     achieve exact replay from their recorded run artifacts (ledger + periodic
     flow snapshots), never by assuming cross-GPU bit identity.

---

## 8. Opt-In Flag and Fallback Contract

The Wasm core **defaults to off** in Phase 1:

- **Runtime / Session API**: `RuntimeOptions.wasmCore?: boolean` (default `false`).
- **Browser API (`simfile/browser`)**: `BrowserWorldOptions.wasmCore?: boolean`
  (default `false`).
- **CLI (`simfile run`)**: `--wasm-core` boolean flag or `SIMFILE_WASM_CORE=1`
  environment variable (CLI flag takes precedence; defaults to `false`).

Automatic fallback to JS (never throws on unavailable or failing Wasm):

1. Flag is `false` or omitted -> pure JS path, zero Wasm module instantiation.
2. `typeof WebAssembly === "undefined"`, CSP blocks Wasm, or `simfile/browser`
   was not initialized via `await initWasmCore(source)` -> falls back to JS and
   exposes the reason via `session.wasmCoreFallbackReason`,
   `getWasmCoreFallbackReason()`, and `RuntimeTrace.diagnostics`.
3. Missing required exports, ABI version mismatch, linear-memory allocation
   failure, or mid-run Wasm error -> `advanceBodiesViaWasm` keeps all JS
   mutations atomic until Wasm returns success, so `ClearanceWorld` catches the
   failure, disables Wasm permanently for that world, logs/records the fallback
   reason once (and surfaces it in `diagnostics` / CLI stderr), refreshes
   footprints, and runs the JS loop for identical output.
4. Per-tick feature fallback (e.g. an active body carries a `PrivateFootParty`
   `trip.foot` callback) -> runs JS `advanceBodies` for that tick only, keeping
   `body.footprint` synchronized.

Timer discipline:

- Neither `src/wasm/`, `src/runtime/`, nor `src/browser/` implementation files
  may call `setTimeout`, `setInterval`, `Date.now`, or `performance.now`.
  Benchmarks and timing instrumentation live strictly in test/benchmark scripts.

---

## 9. Measured Phase 1 Pilot Results

Measured on Apple silicon (Node 22.23.5 and headless Google Chrome 158 Web
Worker loading `dist/wasm/simfile-core.wasm` over HTTP `application/wasm` via
`initWasmCore(fetch(...))`), comparing `wasmCore: false` (JS) vs `wasmCore: true`
(Wasm):

| Environment | Fixture (5,000 members) | Ticks | JS mean / median | Wasm mean / median | Speedup (mean / median) | Byte-identical |
|---|---|---:|---:|---:|---:|---|
| Node 22 (pilot) | Multi-service settlement (18 bodies, 13 lines, `5s/tick`) | 600 | 11.48 / 11.18 ms | 3.16 / 2.92 ms | **3.63x / 3.83x** | Yes |
| Node 22 (pilot) | Multi-service settlement (30 bodies, 20 lines, `5s/tick`) | 300 | 24.21 / 24.02 ms | 5.17 / 4.90 ms | **4.68x / 4.90x** | Yes |
| Node 22 (hardened) | Multi-service settlement (18 bodies, 13 lines, `5s/tick`) | 300 | 14.26 / 13.82 ms | 4.07 / 3.62 ms | **3.50x / 3.82x** | Yes |
| Node 22 (hardened) | Multi-service settlement (30 bodies, 20 lines, `5s/tick`) | 200 | 27.81 / 27.74 ms | 6.23 / 5.84 ms | **4.46x / 4.75x** | Yes |
| Node 22 | `crowdDetailWorld(5000)` (0 bodies, `foot_spacing: 0.65`) | 600 | 0.89 / 0.85 ms | 0.80 / 0.72 ms | 1.11x / 1.18x (0 bodies) | Yes |
| Chrome 158 Worker | Multi-service settlement (18 bodies, 13 lines, `5s/tick`) | 600 | 6.94 / 6.80 ms | 2.27 / 2.10 ms | **3.06x / 3.24x** | Yes |
| Chrome 158 Worker | Multi-service settlement (30 bodies, 20 lines, `5s/tick`) | 300 | 11.67 / 11.70 ms | 3.99 / 3.70 ms | **2.92x / 3.16x** | Yes |
| Chrome 158 Worker | `crowdDetailWorld(5000)` (0 bodies, `foot_spacing: 0.65`) | 600 | 0.60 / 0.50 ms | 0.55 / 0.50 ms | 1.09x / 1.00x (0 bodies) | Yes |

Compatibility verification: `examples/small-town`, `examples/apron`, and
`examples/ants` (500 ticks each) produce byte-identical `ledger.jsonl`,
`report.json`, `telemetry.json`, and `viewer-trace.json` under `wasmCore: true`
vs `wasmCore: false`. `clearance-world.test.ts`, `clearance-deadlock.test.ts`,
the equivalence matrix (`src/wasm/clearance-equivalence.test.ts`), and a
2,000-tick randomized multi-body fuzz world are all gated for byte-identity.

