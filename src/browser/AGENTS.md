# Browser World Entry

This folder owns the public `simfile/browser` subpath: a browser-safe way to
step a Simfile one tick at a time over the native trace engine.

## Files

- `browserWorld.ts` validates the caller's source and options, parses with the
  native schema, and wraps one `createSimfileTraceSession`
  (`../runtime/trace-session.ts`). It adds no mechanics of its own.
- `browserRecord.ts` backs `record`: the world steps every tick in full
  through the run record stream `simfile run --local` writes with
  (`../runtime/run-record-stream.ts`), refuses `seek` and
  `scheduleNavigation`. With `record: true` the stream's spools are in memory
  and `record()` returns the files as text chunks of about a megabyte, since a
  long run's artifacts exceed the longest string a JS engine holds. With
  `record: { spool() }` the host's spools take each tick as it steps (a blob
  store, a file) and `recordParts()` hands back each file as text and those
  spools, so a long run never holds its trace. A crowd run's recompute recipe pins the
  engine identity, which the caller computes in Node (`engineIdentity()`).
- `browserRecord.test.ts` proves those files equal the CLI's on disk, byte for
  byte, for a plain world with acts, a crowd world and a host sink written
  tick by tick.
- `index.ts` is the public barrel: `createBrowserWorld`, `initWasmCore`,
  `getWasmCoreFallbackReason`, its limits, and the session, act, sample, and
  event types a browser caller needs. Call `await initWasmCore(source)` before
  passing `{ wasmCore: true }` on browser main threads (sync compile > 4 KB
  is disallowed); `simfile/browser` intentionally excludes the embedded base64
  `.wasm` payload.
- `browserWorld.test.ts` proves stepped output equals `runSimfileTrace`.
- `browserWorldActs.test.ts` covers act application, refusal, and cross-tick
  idempotency through the native world.act rules.
- `browserWorldSafety.test.ts` covers native validation and hostile input.
- `browserBundle.test.ts` is the esbuild probe: it bundles the entry for the
  browser, pins the module allowlist, and runs the bundle in a realm with no
  Node globals.
- `browserMap.test.ts` runs a world whose map file comes in through `files`
  and proves it matches `simfile run --local` on the same files on disk.
- `browserData.test.ts` runs a world whose spatial sections live in `data`
  sidecar files and proves browser/CLI parity, manifest digests, and tamper rejection.
- `browserWorld.test-helper.ts` holds the shared authored walk fixture.
- `cohortBenchmark.ts` builds the cohort benchmark worlds (`examples/small-town`
  at one minute a tick scaled, the ten-district `crowdDetailWorld` with
  `foot_spacing`, and the 42-place `routePlannerWorld` with continuous walk
  speeds and 30-minute planner refreshes) and summarises tick times; it is not
  exported from `index.ts`. `cohortBenchmark.test.ts`,
  `crowdDetailBenchmark.test.ts`, and `routePlannerBenchmark.test.ts` are their
  guarded budgets, `scripts/cohort-benchmark.ts` the documented measurement.
- `movementProfilesBenchmark.ts` and `movementProfilesBenchmark.test.ts`
  exercise 5,000 movers mixed across 3 movement profiles with cyclic timed
  openings and linked groups in `simfile/browser`.
- `coarseJumpBenchmark.ts` and `coarseJumpBenchmark.test.ts` measure busy-window
  like-for-like (`full` step vs `coarse` step with identical sampling), `seek()`
  separately, and 06:00 to 18:00 `seek()` jumps with `coarse -> full` handoff on
  a 5,000-member, 60-named-actor, 18-body / 13-service shared-stop settlement
  world.
- `apronExample.test.ts` covers `examples/apron` in browser and native runs.

## Rules

- Never add a second engine here. A new mechanic belongs in `../runtime/` and
  must reach the batch trace and this entry through the same session.
- Everything reachable from `index.ts` must stay free of Node builtins,
  filesystem, network, process, database, and server code. Import the exact
  module needed (`../world/addresses.js`), never a wide barrel
  (`../world/index.js`, `../runtime/trace.js`, `../index.js`).
- Extending the bundle's reach means extending the allowlist in
  `browserBundle.test.ts` on purpose, in the same change.
- The entry reads no files. Referenced map and `data` sidecar files arrive as text in the
  `files` option, keyed exactly as the Simfile writes them.
- A Simfile that declares `dynamics` is refused. A dynamics provider is
  trusted local Node code and is never loaded, bundled, or evaluated here.
- No domain data, presentation, timers, or wall-clock reads: the caller owns
  pacing and calls `step` once per tick.
- Named exports only; keep files under 400 lines.
