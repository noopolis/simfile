# Runtime

This folder contains deterministic Simfile runtime helpers.

Movement with a clearance binding advances in 48 equal slices per tick
(`clearance-world.ts`, with the JS body-sweep kernel in `clearance-step-js.ts`).
From 24 bodies on, the sweep's occupancy check and the crossing-yield pass look
up candidates in a uniform grid (`clearance-grid.ts`, cells twice the mean
footprint) instead of trying every pair; the grid only drops pairs whose bounds
cannot overlap, so a step is byte-identical to the all-pairs loops.
An occupied swept footprint holds a body and its entire travelling party.
Positions, sub-tick progress and physical arrivals come from the same tick
in native runs and browser sessions. Parked bodies continue to occupy space.
Approaching bodies keep crossing paths clear over a short physical distance.
Their lookahead stops at stationary portions and is bounded independently of travel time.

Circulating bodies follow the same physical clearance rules. Their service
continues when empty. Riders walk to a stop, wait until a body actually
arrives, alight at the declared stop and finish the walk to their place.
The tick records boarding, alighting, each body's poses and passenger IDs.

With `navigation.foot_spacing`, `foot-traffic.ts` reserves pedestrian sweeps
on the shared tick clock. Initial and arrived occupants retain their physical
spots until departure, but only at their own declared spot (`foot_starts`,
`foot_places`): a walker ending at a place's shared point goes in
(`NavigationWorld.keepsSpot`), so every arrival gets through one door, up to
the place's `rest_capacity`; one over it waits outside, held as `full`.
`place-entry.test.ts` covers it. Walking, service transfers and private parking transfers
share the same space index. The timed trail carries any crowd-induced holds.

`foot-jams.ts` repairs mutual holds. A walker with no headway for three ticks
is jammed. Each tick, the wait-for graph over jammed walkers (bodies in the
way, junction holders, opposing users of a single-file passage) is searched
for cycles. In each cycle the first party, youngest first among those in
another's physical way, whose yield frees a partner gives way: it drops its
claims and steps to the nearest reachable spot clear of its partners' paths,
or backs along its own course, until nobody waits on it or twelve ticks pass.
A walker backing off asks only those behind it going its own way to back off
too, never one coming the other way.
`foot-flows.ts` finds who meets an opposing flow each tick: someone heading the
other way within eight walker widths. Those walkers keep right: one that
stepped out to pass goes back to its own lane, and a blocked one gets round an
oncoming walker on its own side. A crowd all going one way uses the full width,
and nobody is pulled back into their lane within two walker widths of a
stretch's ends, so walkers merge at hubs. Any walker queues behind a waiting
one on its own side.
With no spot free, the one that backs off is the first with room behind it: a
walker where its walk begins has none.
Spots come only from walkable ground (`foot-ground.ts`): the centre lines and
passing lanes of walking courses joined so far and declared standing spots, so
a yielder never leaves a deck, a stair or a sidewalk.
`foot-exit.ts` reserves the bend ahead of a leading walker.

`foot-interest.ts` chooses each walker's detail per tick (`docs/FOOT_INTEREST.md`).
A walker outside every interest zone whose padded reach meets no other walker or
resting body is coarse: it takes the same slice steps against `EmptySpace`, so
its motion equals full detail exactly. A body joining mid-tick replays the coarse
walkers it could reach into the real slices first. `crowd-detail.ts` adds
observer-driven crowd detail for cohorts under `foot_detail: adaptive`: cohort
members attach to `FootTraffic` only within `detail_radius` (default
`30 * foot_spacing`) of a named actor or a place/stop watched by a rule,
generator, probe, marker or granted sense, and advance coarsely outside those
zones without spacing work. `foot-walker.ts` holds the shared walker types and
`FootCensusTracker`; `foot-city.test-helper.ts` builds the synthetic city used by
the equivalence and opt-in scaling tests.

- `clock.ts` resolves tick, simulated time, and phases.
- `dynamics-guard.ts` makes legacy trace/live runtimes fail closed when a
  Simfile declares a dynamics module they would otherwise ignore.
- `condition.ts` evaluates the shared `when:` condition tree. Also exports
  `conditionVariableIds` (variable storyline increment): every variable id a
  condition tree references, deduped — `[]` for a phase/event condition.
  `trace-compile.ts`'s `compileRules` precomputes this per rule
  (`RuleRuntime.variableIds`) so `step-tick.ts`/`rule-actions.ts` can thread
  it onto that rule's own emitted events without re-walking the tree.
- `expression.ts` evaluates the closed arithmetic `eq` subset.
- `numeric.ts` is the shared `RangeSpec`/`clampAndRound` primitive used by both
  `trace-run.ts` and `rule-actions.ts`.
- `derived-walk.ts` derives walks for moves no declared route serves: the
  map's shortest way between where each rider stands at the two places, its
  time the length over the rider's `walk_speed` rounded up to whole ticks, a
  party at its slowest member's pace. `trace-compile.ts` exposes it through the
  `travel` resolver: a named route, else a declared route for the pair, else
  a derived walk. A world with no walking speed derives nothing.
- `ride-acts.ts` serves the `affordance:board` and `affordance:leave` body
  acts: the stops each place boards and alights each line at (from declared
  ride routes), an open ride booked through `departParty`, leaving at the
  stop the body stands at through `ScheduledServices.alightHere`, and the
  doors a tick's queued acts hold. `service-model.ts` holds the shapes
  `ScheduledServices` keeps per line, run and booking.
- Goals (`docs/GOALS_AND_TRIPS.md`, reference `reference/goals`): `goal-types.ts`
  is the behavior contract (situation, senses, notices, the `go` act);
  `goal-time.ts` the one clock's days, openings, deadlines and outcomes;
  `goal-agenda.ts` one actor's goal instances; `goal-senses.ts` reads
  `sense:here` and derives notices from two readings of granted senses;
  `goal-seeker.ts` is the pure built-in policy with habit and mode
  preferences; `goal-engine.ts` settles arrivals, openings and give-ups,
  asks mechanical policies at the end of a tick, lands their acts after
  agentic ones, lowers every `go` onto `departParty` in `rule-actions.ts`,
  and serves `observe` with the grant check. `world-act.ts` validates and
  ledgers an agent's `affordance:go` act.
- Route planners (`reference/goals#route-planners`): `route-planner.ts` is the
  instrument (closure history, snapshots every `refresh` sampled `latency`
  ago, query normalization and hashing, answers cached per snapshot, seeded
  noise, lookup ids, their two-snapshot retention, and an unhashed fast path
  for non-departing mechanical policy reads); `planner-graph.ts` caches
  speed-independent open graphs, mode-filtered declared-route adjacency lists,
  and all-pairs walk-length matrices under bounded LRU limits;
  `planner-walk-lengths.ts` computes those matrices by single-source Dijkstra
  and patches the matrix of an actor standing on its own nodes from one shared
  base (only its moved places are searched again, bit for bit equal to a full
  recomputation); `planner-search.ts` runs indexed earliest-arrival and
  latest-departure searches with early target termination and hub-pruned
  derived-walk expansion (one tick per change of way); `planner-closures.ts`
  filters declared walk, ride, clearance routes and service lines by snapshot
  closures; `planner-timetable.ts` holds the declared timetable of each line.
  `step-tick.ts` publishes snapshots after the tick's closures change;
  `goal-engine.ts` skips waking planner-wired cohort members on unchanged
  noiseless snapshots and records a cited lookup as `instrument.answered` just
  before the departure that cites it.
- Cohorts (`reference/goals#cohorts`): `cohort-members.ts` expands members
  from the run seed (setup draws per index, goals resolved per member per
  day); `goal-actors.ts` builds engine actors and the `WakeQueue`, a
  tick-bucketed due-time queue so idle members cost nothing; a member at rest
  holds no presence, transit or foot state (`NavigationWorld.indoors` makes its
  walks end indoors). `trip-streams.ts` assigns every event a stream (`world`,
  or `cohort:<id>` for a crowd trip not recorded) and its own seq through
  `ledgerSlot`; every site that mints a traveller's event takes a slot.
  `trace-session.ts` adds `sample.crowd` and the recorded view `trip_detail`
  keeps; `stream-declaration.ts` (browser-safe) declares written and withheld
  streams in the manifest with a recompute recipe and verifies a recompute;
  `run-streams.ts` adds the Node-only engine identity that recipe pins. `tick-sample.ts` builds a
  sample's occupancy and transit.
- Flow groups (`navigation.flow_groups`): `group-flow-trips.ts` gathers the
  members of cohorts that would take no private vehicle into travelling groups
  (same day's places, leaving within ten minutes, one leader) plus the world's
  declared `navigation.outings` (a share of each start-and-away pair out and
  back around a wall-clock time, nobody on two at once; nothing by default, no
  rhythm by world name);
  vehicle cohorts stay per person (`perPersonMembers`) unless their profile
  sets `flow_groups`.
  `group-flow-journeys.ts` runs each group on its leader's agenda with the
  person's own `decideGoalSeeker`, walks it on the links (`group-flows.ts`),
  queues it at the stop and, through `ScheduledServices.crowd`, alights it and
  boards it up to a body's free seats just before bodies leave, splitting a
  group that does not fit. Riders appear in `passengers` under their member
  ids. `group-flow-world.ts` builds the links, observers and journeys. Nothing
  there reads a camera. A cohort whose own profile sets `flow_groups` rides:
  `group-flow-profiles.ts` builds that profile's classed links, the openings
  that hold its classes and cheapest rides by length weighed by its
  `class_costs`; `group-flow-rides.ts`
  plans walk to the parked vehicles, ride, park at the rest place nearest the
  goal on foot and walk on; `group-flow-sample.ts` splits link loads by
  profile and adds riders' link entries, trips by mode and parked vehicles;
  `group-flow-trip-tally.ts` counts trips by main mode as they end.
- `replan.ts` is the go of an actor already on foot: it leaves its way where
  it stands, walks on from there (`derived-walk.ts` `fromHere`) and records
  `presence.rerouted`. `derived-walk.ts` also joins walks through waypoints
  (`joinWalk`) and settles soft ones (`resolveThrough`), shared with the
  planner. `scheduled-services.ts` holds a rider whose vehicle is full.
- `conflict-yield.ts` holds movers short of `navigation.conflicts` discs.
  An alternating disc keeps its turn in `NavigationWorld.conflictTurns` and
  also sees riders walking to a stop (`ScheduledServices.footWalks`), whose
  holds `ClearanceWorld` drops each tick since `profile-yield.ts` never sees them.
- `profile-yield.ts` resolves shared-node right-of-way (cross-profile and
  same-profile for non-`FootTraffic` profiles with center-distance vertical
  separation), longitudinal link following-distance queuing for all profiles,
  and body crossing yield priority. Flow sampling lives in `tick-sample.ts`.
- `profile-rest.ts` tracks live place resting capacity (`places.<id>.rest_capacity`),
  mid-trip profile switching (`switch_to`, parked profile reclamation,
  `profile.switched`), and multi-leg profile-switch routing for direct policies
  and `route_planner`.
- `linked-groups.ts` coordinates top-level `groups` and cohort `group_size`
  linked parties: shared departures, walking cohesion distance (those far ahead
  of the last member wait for it; those beside it walk on), `on_wait` and
  `on_capacity` splits, `at_destination` / `next_node` / `manual` rejoins, and
  `group.split` / `group.rejoined` lifecycle transitions.
- `planner-openings.ts` indexes cyclic timed openings (`navigation.openings`)
  for route planner expected wait calculations and canonical profile queries.
- Temporal fidelity and coarse time jumps (`specs/FIDELITY.md`):
  `fidelity-schedule.ts` resolves declared and overridden fidelity spans and
  records executed spans; `coarse-movement.ts` runs mesoscopic link-to-link
  travel with BPR link-load delay, exact cyclic opening waits, and closure
  reroutes; `coarse-bodies.ts` and `coarse-services.ts` advance bodies and
  scheduled services with strict FIFO stop queues without 48-slice geometry;
  `fidelity-handoff.ts` materializes physical state on `coarse -> full`
  transitions and enforces overlap, FIFO, capacity, and cohesion invariants;
  `coarse-encounters.ts` evaluates seeded co-presence encounters per window with
  cooldowns; `fidelity-session.ts` coordinates session transitions and `seek()`.
- `place-spots.ts` picks the nodes a viewer draws each place around.
- `trace-compile.ts` prepares runtime state from a parsed Simfile, including
  `variableFedBy` (declared `fed_by` writer per fed variable) and
  `variableScopes` (declared scope per variable) — both consumed by
  `world-act.ts` for act authorization and envelope scope.
- `generator-draws.ts` compiles and applies the draw generators: `uniform`,
  `normal` and `exponential` stochastic draws (parameters may be `eq`) and the
  `markov` chain step.
- `rule-actions.ts` lowers a fired rule's `do:` actions into world-effect
  events (`world.message`, `world.dm`) or variable
  mutations. Every world-effect event is a world.act variant and carries the
  payload minimum `{sim_time, provenance, actor, target, scope, act_id,
  action, value}`. `runRuleActions`/`emitRuleActionEvents` additionally
  accept the firing rule's own `variableIds` and fold them into each emitted
  event's payload as `variables: string[]` (omitted, never an empty array,
  when the rule's `when:` referenced no variable) — the viewer's join
  surface for "this event was caused by evaluating a condition on variable
  X" (`src/view/runTimelineRecords.ts`'s `buildWorldRecord`).
- `world-act.ts` is the generic `world.act` protocol: the single act surface
  is `variable:set` on a declared `fed_by` variable. `validateWorldAct`
  applies the six-code ingestion order (dedup, run_closed, unknown_variable,
  not_authorized, not_finite, out_of_range — reject, never clamp);
  `ingestWorldActs` validates a whole queued batch up front (acts are
  deterministic-driver-supplied, not live agent calls, so ranges/fed_by/tick
  count are static for the run) and groups accepted acts by `at_tick`;
  `applyWorldActsAtTick` applies a tick's accepted acts (last write wins on a
  shared var/tick) and mints each as a canonical `world.act` ledger event with
  `provenance: "agentic"`. Live agent tool binding is a later item — this
  module is the mechanics only. `createWorldActIngestor` is the same
  validation with a dedup set and queue that outlive one submission (an
  `act_id` stays idempotent across ticks); `ingestWorldActs` is one ingestor
  fed once. A live caller passes `openTick`, and an act addressed to an
  already stepped tick is refused as `run_closed`. A refused duplicate never
  displaces the first submission's result, so the applied `event_id` lands on
  the accepted act.
- `step-tick.ts` is the per-tick engine extracted out of `trace-run.ts`
  (memetics increment (a)): `stepSimfileTick(tick, ctx)` resolves the clock,
  applies that tick's queued world.acts, runs generators, recomputes derived
  variables, and evaluates rules — mutating `ctx.state` in place and
  returning the tick's events + variable sample + next seq. It also owns
  `createTraceEvent`, the one canonical-envelope constructor every
  simfile-native trace event (batch or live) is stamped through. This is the
  public seam for a fixture-owned fixed-step production runner instead of
  requiring one big batch loop; the batch loop below is now a thin caller of
  it. `runRule` also
  stamps `variables: rule.variableIds` onto that rule's own `rule.fired`
  payload (when non-empty) and threads the same list into `runRuleActions`.
- `trace-session.ts` owns one bounded run's mutable world
  (`createSimfileTraceSession`): compile, initial state, presence, transit,
  rule latches, the act ledger, event seq, the event fuse, and the post-hoc
  marker scan. `step()` advances exactly one tick through `stepSimfileTick`;
  `ingestWorldActs()` validates acts against the run's one dedup set;
  `finish()` mints `marker.seen` after the last tick. It is the single
  implementation behind both `runSimfileTrace` and the `simfile/browser`
  entry (`../browser/`), so it and everything it imports must stay free of
  Node builtins. Do not import `run-record.ts`, `causalRecording.ts`, or the
  `trace.ts` barrel from it.
- `trace-run.ts` is the batch loop over that session: ingest every queued act
  up front, step each tick, then `finish()`. `trace-recorder.ts` gathers the
  stepped ticks into the `RuntimeTrace`; run records stream instead
  (`run-record-stream.ts`). The session's `finish()` does the
  one thing a live per-tick call can't: a post-hoc
  `scanMarkers` pass over the whole run's events, minting `marker.seen`
  events causing from the marker hit's own source event. Every event's
  causal envelope (`run_id`, `emitter{system:"simfile", stream_id:"world",
  seq}`, `principal_id:"system:simfile.world"`, `recorded_at`,
  `cause_event_ids`) is stamped by `step-tick.ts`'s `createTraceEvent` — see
  `src/ledger/stable.ts`. Rule-fired events cause from that tick's
  `clock.sync` event; rule-emitted world-effect events cause from their
  rule's `rule.fired` event. Queued world.acts (`RuntimeOptions.worldActs`)
  are applied at the start of each tick, after that tick's `clock.sync` and
  before generators/derived/rules, via `world-act.ts`.
- `causal-fixture.ts` maps a runtime trace event onto the
  `noopolis.causal-event.v1` wire shape (specified by `@noopolis/stele`;
  referenced, never imported). This is the real conformance target.
- `causalRecordingContract.ts` owns the immutable causal-recording wire types,
  limits, and version while `causalRecording.ts` owns construction and validation.
- `emit-causal-fixture.ts` is the thin `npm run emit-causal-fixture` entry
  point: prints one schema-shaped JSONL record per line to stdout, no banner.
- `run-record-stream.ts` builds a run record while the run steps (`createRunRecordStream`): each tick's
  validated ledger lines, telemetry sample and viewer entries (facts, presence, spatial and plan samples) go
  into spools the host provides, written as `StreamedArray`s (`run-text.ts`), and only what the closing
  files need of the whole run is kept: who was ever where (`viewer-spatial.ts` `createViewerSpatialIndex`),
  each stream's digest (`createStreamDigests`), the last poses (`createViewerPlanSampler`), marker hits
  (`createMarkerScanner`), and, in a world that declares probes, what probes read. `files()` returns every
  file as literal text and spools in order. `run-record-build.ts` holds the shared pieces (types, report,
  manifest, Moltnet artifact, ledger lines, telemetry shape) and `viewer-trace.ts` the viewer trace's key
  order (`viewerTraceShape`), which `buildViewerTrace` fills from a whole trace. `run-record.ts`
  (`writeRunRecord`, `simfile run --local`) steps a session into the stream with scratch-file spools
  (`run-writer.ts`) and concatenates them into the record, so neither host holds a long run's trace and a
  browser record and `simfile run --local` write the same bytes. It also re-exports the causal-fixture
  builder for a single import surface.
- `viewer-plan.ts` adds the street plan (nodes, links with widths, service
  tracks and stops, body sizes, place positions) and per-sample walker and
  body poses with their in-tick trails to the viewer trace of a world with
  `navigation`. The trace also records `tick_duration_ms` from the clock.
- `trace.ts` is the folder barrel.

Runtime modules must stay independent from Spawnfile internals and browser UI code.
They may produce public artifacts for the viewer, but they must not add Simfile
authoring surface for presentation concerns.

The type-only `simfile/runtime` subpath exports `RuntimeTraceEvent`,
`ViewerContractTrace`, `ViewerTraceFact`, `ViewerTraceInspection`, and
`ViewerTraceInspectionSample`. The four viewer-trace types support fixture-owned
producers of the public viewer artifact; types with no subpath consumer do not
belong on this surface.
