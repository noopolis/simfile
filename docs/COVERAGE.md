# Simfile Coverage

> Generated from `src/coverage/matrix.ts`. Run `npm run coverage:render` after changing the manifest.

This matrix uses seven audit buckets. In `docs/DESIGN.md`, telemetry and markers are configuration, probes are a primitive, and entity lifecycle is the dormant seventh design primitive.

| Subject | Claim | Spec | Status | Evidence |
|---|---|---|---|---|
| top-level · `simfile_version` | Top-level `simfile_version` is structurally validated as `"0.1"`. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/model.ts` |
| top-level · `name` | Top-level `name` is structurally validated as a Simfile identifier. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `spawnfile` | Top-level `spawnfile` is parsed as an optional source pointer. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/model.ts` |
| top-level · `clock` | Top-level `clock` is structurally parsed and required. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `variables` | Top-level `variables` is structurally parsed as an id-keyed map. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `generators` | Top-level `generators` is structurally parsed as an id-keyed map. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `rules` | Top-level `rules` is structurally parsed as an id-keyed map. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `ledger` | Top-level `ledger` storage configuration is structurally parsed. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/schema/parse.test.ts` |
| top-level · `telemetry` | Top-level `telemetry` snapshot configuration is structurally parsed. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/runtime/run-record.test.ts` |
| top-level · `markers` | Top-level `markers` is parsed and evaluated against trace events. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/ledger/markers.test.ts` |
| top-level · `probes` | Top-level `probes` is parsed and evaluated against trace artifacts. | `docs/SYSTEMS_VIEW.md#every-top-level-key` | `implemented` | `src/report/probes.test.ts` |
| primitive · `clock` | Clock duration, simulated time, phases, and tick resolution execute deterministically. | `docs/DESIGN.md#clock` | `implemented` | `src/runtime/trace.test.ts` |
| primitive · `variables` | Driven and derived numeric variables execute with range clamping. | `docs/DESIGN.md#variables` | `implemented` | `src/runtime/trace.test.ts` |
| primitive · `variables` | Measured and instrument-fed variables execute at tick boundaries. | `docs/DESIGN.md#variables` | `deferred` | `src/runtime/trace-compile.ts` |
| primitive · `generators` | Deterministic and seeded stochastic generators execute reproducibly. | `docs/DESIGN.md#generators` | `implemented` | `src/runtime/trace.test.ts` |
| primitive · `rules` | Conditions, crossing modes, variable effects, speech, DM, and wake actions execute. | `docs/DESIGN.md#rules` | `implemented` | `src/runtime/trace.test.ts` |
| primitive · `ledger` | Canonical event envelopes and byte-identical JSONL exports are implemented. | `docs/DESIGN.md#events-and-ledger` | `implemented` | `src/runtime/run-record.test.ts` |
| primitive · `ledger` | SQLite and PostgreSQL ledger persistence are available as runtime backends. | `docs/SYSTEMS_VIEW.md#ledger` | `deferred` | `src/runtime/run-record.ts` |
| primitive · `telemetry` | Snapshot cadence produces a deterministic telemetry artifact. | `docs/SYSTEMS_VIEW.md#telemetry--markers` | `implemented` | `src/runtime/run-record.test.ts` |
| primitive · `markers/probes` | Containment and propagation marker scanning and verdicts are implemented. | `docs/SYSTEMS_VIEW.md#telemetry--markers` | `implemented` | `src/ledger/markers.test.ts` |
| primitive · `markers/probes` | Probe expectations and bounded `after` plus `within` evaluation are implemented. | `docs/DESIGN.md#probes` | `implemented` | `src/report/probes.test.ts` |
| authoring · `map` | An inline map or a GeoJSON map file lowers to the same navigation network whatever the order of its points, ways and features. | `docs/DESIGN.md#authoring-surface` | `implemented` | `src/schema/map-determinism.test.ts` |
| authoring · `map` | A world rewritten with a map keeps the topology and every event of its hand-written navigation form; only positions along derived courses move. | `docs/DESIGN.md#authoring-surface` | `implemented` | `src/schema/map-lower.test.ts` |
| authoring · `map` | The browser runtime, given the map file text in `files`, reproduces `simfile run --local` event for event and sample for sample. | `docs/DESIGN.md#authoring-surface` | `implemented` | `src/browser/browserMap.test.ts` |
| authoring · `derived-walking` | A walk derived from place points and a walking speed takes the way and travel time of the hand-written route it replaces and runs byte for byte like it; a declared route for the pair still wins. | `docs/GOALS_AND_TRIPS.md#derived-routing-and-travel-time` | `implemented` | `src/runtime/derived-walk.test.ts` |
| authoring · `derived-walking` | Worlds that declare no walking speed run byte-identical to the engine before derived walking. | `docs/GOALS_AND_TRIPS.md#derived-routing-and-travel-time` | `implemented` | `src/runtime/derived-walk.test.ts` |
| authoring · `derived-walking` | `fixtures/maps/small-town-walks` (small-town before goals) and `fixtures/maps/tram-street` drop their walk-only routes and keep every event and sample but the route name. | `docs/GOALS_AND_TRIPS.md#build-order` | `implemented` | `src/browser/smallTownExample.test.ts` |
| authoring · `goals` | The goal_seeker gives the same act for the same sensed situation, weighs declared mode preferences, learns habit, and draws a stochastic margin per goal and day. | `docs/GOALS_AND_TRIPS.md#deciding-when-to-leave` | `implemented` | `src/runtime/goal-seeker.test.ts` |
| authoring · `goals` | Goals on the one world clock open per kept day, cross midnight, and end met, late or missed; a silent agent's goal ends missed with no fallback. | `docs/GOALS_AND_TRIPS.md#goals-and-time` | `implemented` | `src/runtime/goal-engine.test.ts` |
| authoring · `goals` | Deterministic, stochastic and agent actors read the same granted senses and the same notices; ungranted senses and unauthorized go acts are refused; ledgers repeat whatever order actors are written in. | `docs/GOALS_AND_TRIPS.md#the-behavior-contract` | `implemented` | `src/runtime/goal-engine.test.ts` |
| authoring · `goals` | An agent's go acts from `simfile run --acts` move it and land in the sealed ledger as agentic world.act events. | `docs/GOALS_AND_TRIPS.md#built-slice-2` | `implemented` | `src/run/run-driver.test.ts` |
| authoring · `goals` | A go travels exactly the way it names (a route id, or `walk` for the derived walk) and its habit learns under it; strict input, and a go that cannot start is refused at its tick and asked about again. | `docs/GOALS_AND_TRIPS.md#built-slice-2` | `implemented` | `src/runtime/goal-acts.test.ts` |
| authoring · `goals` | Unknown or all-zero mode preferences, upside-down margins and a route called `walk` are refused; agents without `affordance:go` and goals with no way there warn. | `docs/GOALS_AND_TRIPS.md#built-slice-2` | `implemented` | `src/schema/goals-semantic.test.ts` |
| authoring · `goals` | `examples/small-town` runs its commuters from goals, not commute rules, identically in the browser and the native run. | `docs/GOALS_AND_TRIPS.md#build-order` | `implemented` | `src/browser/smallTownExample.test.ts` |
| authoring · `route-planner` | On `fixtures/maps/closure-day` the planner user leaves earlier and meets its goal while the habit user arrives late; the departure cites the recorded `instrument.answered`, which cites its snapshot. | `docs/GOALS_AND_TRIPS.md#built-slice-3` | `implemented` | `src/runtime/route-planner.test.ts` |
| authoring · `route-planner` | No answer reads closures newer than now minus the planner's latency; the same query against the same snapshot gets the same answer, noise included; unrecorded agent lookups never shift a mechanical actor's answers. | `docs/GOALS_AND_TRIPS.md#the-route-planner-as-an-instrument` | `implemented` | `src/runtime/route-planner.test.ts` |
| authoring · `route-planner` | Ride legs come from the declared timetable (access, wait, ride, exit) and match the boarding and arrival of a rider who follows them; journeys change at places; expired and unknown lookups move without their cause. | `docs/GOALS_AND_TRIPS.md#built-slice-3` | `implemented` | `src/runtime/route-planner.test.ts` |
| authoring · `route-planner` | Unknown, ungranted or misplaced planners and malformed instruments are refused. | `docs/GOALS_AND_TRIPS.md#built-slice-3` | `implemented` | `src/schema/goals-semantic.test.ts` |
| authoring · `route-planner` | `fixtures/maps/closure-day` runs identically in the browser and the native run, planner snapshots and recorded lookups included. | `docs/GOALS_AND_TRIPS.md#built-slice-3` | `implemented` | `src/browser/closureDay.test.ts` |
