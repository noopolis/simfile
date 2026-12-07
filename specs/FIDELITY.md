# Temporal Fidelity and Coarse Time Jumps

Status: design proposal (no implementation yet).

This spec defines per-span simulation fidelity for Simfile 0.2 so a run can
advance through skipped intervals at low spatial cost and resume full physics
at a target time. It builds on level-of-detail simulation, transport
modelling's microscopic / mesoscopic / macroscopic hierarchy (mesoscopic flow
moves actors link to link by link load without coordinates), off-lot story
progression (The Sims), and discrete-event simulation.

Simfile stays genre-neutral: places, links, corridors, movers, bodies,
services, profiles, slots, and encounters apply equally to foraging ants,
factory floors, offices, and large settlements.

## 1. Fidelity Levels and Span Schedules

A run selects one of three fidelity levels for any tick span:

| Level | Spatial model | What advances | Typical use |
|---|---|---|---|
| `full` | Microscopic: 48 slices/tick, `FootTraffic` 2D spacing (`foot_detail`), `ClearanceWorld` sweeps, shared-node yielding, `[x, y, z, heading]` poses and trails. | Every mechanic as today. | Active viewing, fine spatial probes, contact-sensitive spans. |
| `coarse` | Mesoscopic / discrete-event: link-to-link and place-to-place moves with planner + link-load travel times; no 48-slice geometry or coordinates. | Clock, variables, generators, rules, goals, services, capacities, groups, cohorts, and probabilistic encounters. | Fast-forwarding hours ahead, background spans, interactive time jumps. |
| `summary` | Macroscopic: aggregate place and cohort counts updated by flow rates and expected travel times; named actors settle at place granularity. | Clock, variables, generators, variable/phase rules, aggregate counts, and goal tallies. | Quiet overnight warmup, multi-day skips where individual trajectories do not matter. |

Fidelity can be declared in the Simfile (additive to `0.2`; omitted means
`full` everywhere, preserving byte-identical runs) or overridden at run time:

```yaml
fidelity:
  default: full
  spans:
    - { from: "00:00", to: "06:00", level: summary }
    - { from: "06:00", to: "18:00", level: coarse }
  encounters:
    window: 1m          # co-presence overlap window (rounded to ticks)
    place_rate: 0.12    # base chance per overlapping pair per window at a place
    link_rate: 0.04     # base chance per overlapping pair per window on a link
    cooldown: 15m       # minimum gap between repeat encounters for the same pair
    kinds: [met, talked, delayed]
```

Run-time overrides:

- **CLI**: `simfile run <file> --fidelity 0..720=summary,720..9360=coarse`
- **Session / Browser API**: `session.seek(targetTick, { fidelity })` (or
  `stepSpan(targetTick, level)`). Noopolis's worker `seek` calls
  `session.seek(target, { fidelity: "coarse" })` instead of calling `step()`
  thousands of times at `full`.

## 2. What `coarse` Keeps and Drops

`coarse` removes 48-slice spatial physics while keeping the world's causal
story, capacity limits, and population dynamics intact:

- **Link-to-link movement (mesoscopic)**: Each trip keeps its planned route or
  derived node sequence (`via`) and advances on a tick-bucketed exit queue
  `(links, linkIndex, enterTick, exitTick)`. Link travel time is
  `ceil(length / speed)` plus expected cyclic opening wait from
  `navigation.openings` and a load delay factor
  `1 + alpha * (load / capacity)^beta` derived from active movers on that link
  and the link's `lanes` / `width`. Closures (`navigation.changes`) reroute
  affected trips on the next link boundary when `replan: true`.
- **Services, capacities, rests, and groups**: Circulating service bodies
  follow their stop timetable (`travel_ticks + dwell_ticks`) without 48-slice
  sweeps. Boarding still enforces `service.capacity`, FIFO stop queues, and
  linked-group party sizes (`split` / `rejoin`). Places still enforce
  `rest_capacity` and `switch_to` parked-profile slots (`ProfileRestTracker`).
- **Goals, rules, variables, and cohorts**: `Clock`, `generators`, derived
  variables, `rules`, `GoalEngine` (`WakeQueue`, `habit`, `goal.met/late/missed`),
  `RoutePlanner` snapshots, `sample.crowd`, and `sample.flows` (`byProfile`,
  `byCorridor`) all run on tick boundaries. When no generator, rule, or wake
  fires on quiet ticks, `coarse` can skip straight to the next scheduled tick
  event (discrete-event advance).
- **Dropped in `coarse`**: `FootTraffic` sweeps and `FootSpace` indexing,
  `CrowdDetail` bounding-box passes, `foot-jams`, `ClearanceWorld` swept
  envelopes, body deadlocks, `profile-yield` crossings, and per-tick `at`,
  `trail`, `trailTimes`, and `motion` arrays.
- **Co-presence encounters (interference without coordinates)**:
  Two movers sharing a **place** or **link** over `d` overlapping ticks draw
  from `SHA-256(run_seed : "encounter" : window_index : a : b : location)`
  (sorted `(a, b)`) with probability `p = 1 - (1 - rate)^(d / window_ticks)`
  (scaled by link load for `delayed`). To stay linear in cohort size, pair
  draws cover named-named, named-cohort, and watched actors, while
  cohort-cohort crowding folds into link-load delay and corridor `delayed`
  counts. Accepted draws emit canonical `encounter.met`, `encounter.talked`, or
  `encounter.delayed` events (`actors: [a, b]`, `location`, `fidelity: "coarse"`,
  no `at` pose). `delayed` adds a bounded link-exit penalty; `talked` adds a
  short dwell and surfaces as a notice or rule trigger without fake coordinates.

## 3. Determinism and Calibration Against `full`

- **Mechanical determinism**: Same `source + seed + pinned agentic/external acts
  + fidelity schedule` produces a **byte-identical** ledger and final state for
  mechanical actors. Pair evaluation sorts by `(location, actorA, actorB)`.
- **Non-deterministic actors**: Same rule as `docs/DESIGN.md`. Live LLM or
  external actors are not identical across fresh runs; on replay their recorded
  `agentic` and `external` acts are pinned as inputs and mechanical ticks repeat
  identically for the same schedule. Live agent turns are not invoked mid-jump
  (silent agents keep the no-fallback rule unless a caller pauses at a wake).
- **Agreement between `coarse` and `full`**: A `coarse` jump does not equal a
  `full` run tick-for-tick (microscopic jams shift individual arrivals). Over
  multi-hour runs it must agree statistically on five observables:
  1. Median and p90 trip duration per route/corridor/profile (within 15%).
  2. Time-averaged and peak place occupancy and cohort counts (within 10%).
  3. `goal.met`, `goal.late`, and `goal.missed` rates (within 5 percentage points).
  4. Service boarding counts, full-capacity holds, and `rest_capacity` holds (within 15%).
  5. Mean encounter rate per actor-hour within `0.25x` to `2.0x` of `full` proximity pairs (`dist <= encounter_radius`, default `3 m`, cooldown-gated).
- **Verification**: A calibration suite runs genre-distinct fixtures (e.g.
  `ants`, multi-district transit, multi-profile movement, and a contended
  fixture with `foot_spacing` on, peak link loads above capacity, and shared
  service stops) at `full` and `coarse` on identical seeds, checks these
  tolerances, and locks link-load `(alpha, beta)` and encounter rates.

## 4. Handoff from `coarse` (or `summary`) Back to `full`

At target tick `T`, upgrading from `coarse` to `full` materializes exact
physical state in deterministic `actorId` order before tick `T` steps:

- **In-transit foot/profile movers**: Compute link fraction
  `f = clamp((T - enterTick) / max(1, exitTick - enterTick), 0, 1)`, map to
  global `progressSteps = round(routeFrac * totalSteps)`, and attach via
  `FootTraffic.join()` (which already searches lanes `[1, 0, -1, 1.85, -1.85]`).
  If all lanes at `f` are occupied, step backwards along the link in half-body
  increments until clear; if still blocked, set `awaitingEntry: true`
  (`navigation: "crowded"`).
- **In-transit bodies (services and private)**: Place each body at its
  interpolated `progressSteps` along its current leg `path`. On any corridor
  with overlapping footprints, sort bodies by `(departed, id)` and back trailing
  bodies along their course by `(len1 + len2) / 2 + 0.5` m (preserving order,
  never swapping).
- **Waiting riders at stops**: `ScheduledServices` keeps explicit FIFO queues
  `(enteredTick, actorId)` (treating linked groups as atomic) throughout
  `coarse`. On handoff, `FootTraffic.holdStationary()` places waiting riders in
  queue order along the stop approach so no one jumps the line.
- **Resting actors at places**: Named actors take their declared
  `foot_places[actor][place]` / `foot_starts` node, or the nearest unoccupied
  walkable spot at `place.at` via `FootTraffic.arrive()`. Cohort members remain
  indoors (`indoors = true`) with no ground footprint until they depart.
- **Upgrading from `summary`**: First realize aggregate cohort place counts
  into concrete member resting places deterministically via
  `SHA-256(run_seed : "realize" : T : memberId)`, then run the handoff above.
- **Carried state and invariants**:
  - Carried verbatim: `clock`, `variables`, rule latches, `presence`, `transit`
    (`through` marks), `GoalEngine` agendas and `habit`, `WakeQueue`,
    `RoutePlanner` snapshots, `ProfileRestTracker` (`active`, `parked`,
    `counts`), `LinkedGroups` (`linked`, `detached`), `ScheduledServices`
    (`runs`, `passengers`, `bookings`, FIFO queues), and `NavigationWorld.closed`.
  - Verified before tick `T` steps: (1) `passengers.size <= capacity` per body
    and one actor per resting spot or slot (no double-booked seats/spots);
    (2) `occupied(place, profile) <= rest_capacity` and preserved FIFO
    boarding/waitlist order (no queue jumps); (3) zero overlapping footprints
    across stationary and active movers/bodies; (4) linked group members on a
    shared leg materialize within `cohesion` of their leader so handoff never
    triggers a spurious `group.split`.

## 5. Ledger, Replay, Viewers, Probes, and Instruments

- **Ledger and manifest**:
  - Emit `fidelity.changed` (`{ from, to, tick, reason: "schedule" | "seek" }`)
    on every transition and include `fidelity` on `clock.sync` when non-full.
  - The run manifest (`manifest.yaml` / `manifest.json`) records
    `fidelity_schedule: [{ from_tick, to_tick, level }]`. `streams.recompute`
    pins `fidelity_schedule` alongside `seed`, `ticks`, and `acts_sha256` so
    `simfile verify-streams` reproduces withheld cohort streams byte-identically.
  - Telemetry samples tag `fidelity`. In `coarse`, `sample.transit` carries
    `from`, `to`, `route`, `corridor`, `progress`, `ticksRemaining`, `mode`,
    and `group`, omitting `at`, `trail`, `trailTimes`, and `motion`.
- **Viewers (`simfile view` and Noopolis)**: Shade `coarse` and `summary` spans
  on the timeline bar so interpolated history is never mistaken for full physics
  (matching `engineProvenance` honesty). Scrubbing a `coarse` span interpolates
  movers along their corridor link on the client and shows encounter badges
  without inventing trails. After a live `seek`, viewers may step 2 to 5 `full`
  settle ticks to populate headings and trails smoothly.
- **Probes and markers**: State (`variable`, `phase`, `for:`), place, goal, and
  encounter probes evaluate unchanged across `full` and `coarse`, stamping
  `fidelity_levels` on `ProbeEvaluationResult`. Probes or markers that rely on
  microscopic holds or coordinates flag `approximate: true` with a warning when
  spanning `coarse` or `summary`.
- **Instruments (`route_planner`)**: `RoutePlanner` reads closures, timetables,
  timed openings, and `rest_capacity`, all kept in `coarse`. Snapshots
  (`instrument.published`) and cited lookups (`instrument.answered`) remain
  valid across transitions, optionally folding link-load delays into coarse
  snapshots under existing `latency` and `refresh`.

## 6. Cost: Measured Baseline and `coarse` Estimate

Measured on Apple silicon (Node 22) using the bundled Noopolis browser engine
(`simfile` `35a30be`, `5 s/tick`, `foot_detail: adaptive`, `trip_detail: crowd`),
jumping from 06:00 to 18:00 (8,640 ticks, 5,000 cohort members + ~60 named actors):

| Session | Bodies / services | 06:00 to 18:00 (full today) | Throughput | Mean / median / p95 |
|---|---|---|---|---|
| Amsterdam | 18 / 13 | 182.5 s (3.0 min) | 47.4 ticks/s | 21.1 / 18.9 / 35.9 ms |
| Berlin (06:00 to 14:20, 6k ticks) | 30 / 21 | 273.1 s (>453 s for 8.6k) | 22.0 ticks/s (<19 full) | 34.6 ms AM, 67+ ms PM |

Where time goes (unminified V8 CPU profile, 07:30 to 08:30 peak hour, 720 ticks):

- Although `foot_detail: adaptive` already keeps **99.4%** of cohort walker-ticks
  coarse (`513,791` vs `3,350` in Amsterdam; `516,763` vs `3,138` in Berlin),
  **50% to 52%** of CPU goes to `ClearanceWorld.advance`: **28.3%** (Amsterdam)
  to **29.9%** (Berlin) in 48-slice `advanceBodies` (`yieldingBodies` 23%,
  `approachingBody` 17% to 19%, `sweptEnvelope`/`hull` 15% to 17%) and ~20% in
  `applySharedNodeYielding`, `FootJourney`, and `CrowdDetail`.
- **21% to 25%** goes to V8 GC from 48-slice hull, motion, trail, and sample
  allocations; **12%** to `GoalEngine.decide` polling active movers every tick;
  **7% to 8%** to `tick-sample.js` building frames `seek` discards. Only **6% to
  8%** is core non-spatial mechanics (clock, generators, rules, planner, arrivals).

Estimated `coarse` cost (8,640 ticks):

- Bypassing 48-slice `ClearanceWorld`/`FootTraffic` work and intermediate-tick
  sample allocation removes ~80% to 85% of CPU and most GC pressure. Moving
  active trips to an event-driven link-exit queue (instead of polling every tick)
  improves on the existing 5,000-member non-physical baseline (`docs/GOALS_AND_TRIPS.md`:
  1.8 ms/tick median with per-tick samples) to roughly **0.3 to 1.0 ms/tick**
  (1,000 to 3,000 ticks/s): **~3 to 9 s** for a 12-hour `coarse` jump (20x to
  60x faster in Amsterdam, 50x+ in Berlin) and **<0.5 s** at `summary`.

## 7. Open Questions and First Slice

Open questions:

1. **Live LLM actors during a jump**: Should a run with `policy: agent` refuse
   `coarse`/`summary` spans that cross active agent turns, pause at the first
   agent wake, or offer an explicit opt-in "auto-skip / summary wake" mode?
2. **Encounter scope**: Should `encounter.*` live in `world` only for pairs
   involving a named actor or watched place/corridor (matching `trip_detail:
   crowd`), while cohort-cohort encounters stay aggregate counts?
3. **Link-load curve**: Is a fixed two-parameter BPR delay (`alpha = 0.15`,
   `beta = 4`) sufficient across genres, or should `navigation.links` allow an
   optional `delay_model` / `capacity` override?
4. **Backward seeks in live viewers**: Noopolis currently restarts from tick 0
   when seeking backward; pairing `coarse` jumps with periodic full snapshots
   (e.g. every simulated hour) would make backward seeks near-instant too.

Proposed first slice (small, testable, no schema breaking changes):

1. **Runtime `coarse` stepping + `seek(targetTick, { fidelity: "coarse" })`**
   on `SimfileTraceSession` and `BrowserWorldSession`, bypassing `FootTraffic`
   and 48-slice `ClearanceWorld` sweeps while keeping goals, timetables,
   capacities, groups, variables, rules, and link-to-link progress.
2. **Deterministic `coarse -> full` handoff** using existing `FootTraffic.join`,
   `holdStationary`, body backoff, and invariant checks (zero overlaps, FIFO
   queues, capacity bounds).
3. **`fidelity.changed` ledger event** and `manifest.fidelity_schedule` wiring
   plus Noopolis worker `seek` integration (`{ type: "seek", tick, fidelity }`).
4. **Calibration & invariant tests** on two fixtures from different genres
   (e.g. `small-town` and `apron`) proving byte-identical replay under a fixed
   fidelity schedule, clean handoff invariants, and 10x+ jump speedup before
   adding probabilistic encounters (slice 2) and `summary` mode (slice 3).
