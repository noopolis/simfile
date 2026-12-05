# Goals, Trips and One Behavior Contract

Status: design, not built. Only "What exists today" describes current code;
everything else is planned. It extends the movement reference
(`website/src/content/docs/reference/navigation.md`) and "Next phase:
populations described by rules" in `docs/FOOT_INTEREST.md`, following
Noopolis decisions 6 to 8 (`noopolis/docs/population.md`) and the weather
add-on rule that truth is never read directly.

## The three owner decisions

A. **One behavior contract for every kind of actor.** Deterministic mechanical
   policies (same sensed situation, same action), stochastic mechanical
   policies (seeded) and LLM or reasoning agents (not repeatable, recorded)
   use the same senses, goals and actions. Determinism is judged from the
   actor's view; the world it senses may be non-deterministic.
B. **Groups with counts (cohorts)** are how populations appear in Simfile.
   Traits stay in Noopolis; Simfile sees groups, places, times and numbers.
C. **Trips are goals, not scripts.** "Be at work by 09:00." The actor decides
   when to leave from its own estimate (habit, or a route planner queried as an
   instrument, never the true future), and the trip can run late on the way.
   Trips may carry required waypoints. Walking routes come from the map and a
   walking speed; hand-written routes stay as overrides.

Known practice: a *policy* in reinforcement learning (deterministic or
stochastic) acting on partial senses (a *POMDP*); goals with arrival windows
are *departure time choice* in *activity-based models* (MATSim, ActivitySim).

## What exists today

- `routes` have `from`, `to`, a required `travel_ticks` and an optional
  `walk`, `ride` or private `clearance` course (`src/schema/movement.ts`).
- Departures come only from the rule action `move`, usually a `fire: once`
  rule on a clock condition (`examples/tram-street/Simfile`). That is a script.
- A walk's pace is its length divided by `travel_ticks` (`startWalk` in
  `src/runtime/clearance-world.ts`). There is no walking speed.
- Trips already run late: crowd holds, closures (wait or detour), waiting for
  the next vehicle and a full standing place all push `arrivalTick` back
  (`clearance-world.ts`, `step-tick.ts`, `scheduled-services.ts`). Services
  have no rider capacity.
- Walks take the shortest way between map points, with ordered `through`
  points. Places have only `label` and `kind`.
- `world.grants` gives each participant an entity, senses and affordances. The
  world server exposes `world_observe`, `world_affordances`, `world_act` and
  more over JSON and MCP and refuses ungranted senses. `world_observe` takes
  only a sense address, no query input.
- The live `world.act` grammar is `variable:set` on a `fed_by` variable; there
  is no movement act. Draws use `SHA-256(run_seed:generator_id:tick:draw)`.

## The behavior contract

Every actor with goals has a **policy**. A mechanical policy is asked only at
its next decision time, at replan points, on arrival and when a goal is added,
so actors with nothing due cost nothing (known practice: *discrete-event
scheduling*). An agent is never asked; it acts when its own runtime wakes it.

What a policy receives (one **situation**):

- `now`: the simulated time and tick.
- `senses`: its granted senses only, in the `simfile.numeric-observation.v1`
  form `world_observe` returns: `sense:agenda` (its goals and their state),
  `sense:here` (place, or transit with progress and hold reason) and wired
  instruments such as `sense:instrument/planner`.
- `affordances`: what it can do now, as `world_affordances` lists them.
- `store`: private memory between decisions (habit times, last plan).
  Mechanical only; an agent keeps its memory in Mneme.
- `draws`: stochastic policies only, a seeded stream.

What a policy returns:

- **acts**, each the `world_act` envelope: affordance, target, typed input.
  Movement is `affordance:go` with `to` and optional `through`, `route`,
  `mode`; it lowers to the existing `move` path, so there is one engine.
- an optional **next decision time** ("ask me at 08:31"), and store updates.

How each actor kind plugs in:

| Kind | Declared as | Runs | Recorded as |
|---|---|---|---|
| Built-in mechanical | `policies.<id>.kind`, a closed, versioned set | In process, synchronous | Mechanical; re-derived on replay |
| Module | `policies.<id>.module`: an Observerfile or a TypeScript module, like a `dynamics` provider | In process, synchronous, guarded like world-surface callbacks | Mechanical; re-derived on replay |
| External agent | `policy: agent` | Its own runtime, through `world_observe` and `world_act` over MCP | Agentic; pinned as input on replay |

Observerfile maps cleanly (`sense`, `store`, `compute`, `act`, and `random()`
on the actor's stream). A TypeScript module gets the same input and output
under the guard rules of `src/world-surface/AGENTS.md` (trusted, not a sandbox).

Mechanical policies read senses through the same grant check as agents; a
policy naming an ungranted sense is a validation error.

## Goals and arrival windows

A goal is a place and a time, held by the actor, never a departure order.

- `at`: a place, an anchor name for cohorts (`work`), or weighted places.
- `by`: arrive by this clock time.
- `early` and `late`: the arrival window. Arriving inside
  `[by - early, by + late]` is on time.
- `not_before`: do not leave before this time (the end of a shift). A goal
  with `not_before` and no `by` means "go then".
- `through`: required waypoints, in order.
- `stay`: how long to remain, which sets the earliest time for the next goal.

Outcomes are mechanical ledger events probes count: `goal.met`, `goal.late`
(minutes late) or `goal.missed`. Known practice: *schedule delay* cost
(Vickrey, Small), the early and late penalties MATSim scores plans with.

## Deciding when to leave

The rule is the same for all kinds: leave when `now >= by - estimate - margin`.
What differs is where the estimate and margin come from.

- **Deterministic.** The estimate comes from habit or a planner answer; the
  margin is fixed for the actor (a cohort may draw it once per member at
  setup). Same estimate, same departure tick.
- **Stochastic.** The margin and whether it asks the planner (`skip_planner`)
  are drawn per trip from its seeded stream, with the frozen distributions
  (`uniform`, `normal`, `exponential`). Same seed, same day.
- **Agent.** It reads `sense:agenda`, may query the planner, and calls
  `world_act` with `affordance:go` when it chooses. The clock never waits.
  A silent agent has no fallback: it stays where it is and the goal ends
  `goal.missed` (WORLD_ONTOLOGY section 6).

**Habit** is the actor's own experience: a smoothed travel time per origin
and goal in its store, updated on arrival, starting from a declared prior or
the free-flow time on the (static, public) map. Known practice: *day-to-day
learning*; MATSim re-runs whole days, here an actor learns within one run.

## The route planner as an instrument

A route planner is a world service, like the weather add-on's stations. Known
practice: *journey planners* (OpenTripPlanner), built on RAPTOR or the
Connection Scan Algorithm for timetabled legs.

- **Knows** the map, walking speeds, declared stops and timetables
  (`dwell_ticks`, `travel_ticks`, hours) and closures older than its
  `latency`. It never knows crowds, live vehicle positions or the future.
- **Quality.** Its error is what it does not model: crowds, holds, skipped
  stops, fresh closures. Optional `error` noise uses the instrument's own
  stream, so adding a planner changes no other draw.
- **Recorded.** Every `refresh` it publishes what it knows as one mechanical
  ledger event, `instrument.published`, naming the tick it sampled. An answer
  (legs, departure time, duration for `from`, `to`, `through`, `arrive_by`)
  is a pure function of that snapshot and the query and carries a lookup id.
  A lookup that leads to a decision is recorded: when a `go` act or a
  mechanical departure names the lookup, the world first ledgers
  `instrument.answered` (query, answer, snapshot event) and the departure
  cites it as its cause (`cause_event_ids` exists on acts). Lookups that lead
  nowhere stay unrecorded, per the ambient rule.
- **Wired** as `sense:instrument/<id>`, granted like any sense, reached by
  agents over the world server MCP. Queries need a bounded, schema-checked
  `input` on `world_observe` for senses that declare one (planned).

## On the way: delays and replanning

Delays come from the engine that exists: crowd holds, closures, waiting for
the next vehicle, a full standing place. Planned: `sense:here` reports the hold
reason and wait time, and a policy is asked again at **replan points** (a
closure ahead, a wait longer than `replan_after`, a transfer, a waypoint). It
keeps going or acts `go` again from where it stands; the engine already
detours at the next junction. An agent sees the same senses and may act any
time. Known practice: *within-day replanning* (MATSim).

**Waypoints.** `through` lists places to pass, in order; each leg is routed
and joined as walks already do. Noopolis writes it only for actors who hold
the preference.

## Derived routing and travel time

- **Place points.** A place gains `at: <point>`. A walk between any two
  places is then the existing shortest way, with no route entry.
- **Walking speed.** `walk_speed` in metres per second, on `movement`, a
  cohort or an actor. A derived walk takes
  `ceil(length / walk_speed / seconds_per_tick)` ticks.
- **Ride legs.** Access walk, timetable wait, in-vehicle time (`travel_ticks`,
  `dwell_ticks`), transfer walks, exit walk. The planner finds them; `go` with
  `mode` registers the ride as today.
- **Overrides (exists).** A declared route still wins, with its own
  `travel_ticks`; `route:` on `go` selects it.

## Cohorts

A cohort is a group with a count, a seed and a mechanical policy. No member
is written in the file.

- **Ids** are `cohort:index` (FOOT_INTEREST), ordered by cohort id then
  index. `seed` names the cohort's draw streams (default: its id).
- **`params`** override policy parameters; a range (`uniform`, `normal`) is
  drawn once per member, so 800 commuters get 800 margins from one line.
- **Anchors** are named, optionally weighted place lists (`home`, `work`),
  drawn once per member; `at: work` resolves to each member's own.
- **Spreads**: goal times and stays may be distributions, drawn per member
  per day.
- **Lazy members** have state only from their first departure; interest
  management keeps moving ones cheap. Named individuals stay under `actors`.

## How Noopolis populations compile

Traits are kept once, in Noopolis, and compiled per target.

| Who | Simfile gets | Spawnfile gets |
|---|---|---|
| Crowd (NPCs) | A cohort: count, seed, mechanical policy, parameters drawn from ranges | Nothing; no agent |
| Player | One body under `actors`: senses, actions, goals, `policy: agent` | The agent: identity, persona, tools |
| Promoted member | Keeps its body and derived id under `actors` with `policy: agent`; the cohort skips that index | A new agent whose memory is seeded from the body's ledger history |

- For crowds, traits become plain numbers and places: a rain dislike becomes
  `rain_tolerance: 0.8`; "bartender" becomes a `work` anchor on bar places, a
  night-shift goal and bar places for outings.
- For players, the same traits also become Spawnfile identity text.
- Simfile never sees trait names, only cohorts with numeric parameters;
  expanding people from a seed at run time keeps worlds under the size cap.

Known practice: *crowd archetypes* versus *hero characters* in game crowd
systems, with *cognitive level of detail* deciding who gets a mind.

## Determinism and replay

- **Setup draws:** `SHA-256(run_seed:kind:cohort:index:key)` (kinds such as
  `param`, `anchor`, `goal`). Growing a cohort keeps its first members
  (prefix stability); adding a cohort changes no other draw.
- **Policy draws:** `SHA-256(run_seed:policy:actor:tick:draw)`, one stream per
  actor.
- **Order.** Policies decide from the sealed state at the end of a tick; their
  acts land at the next tick boundary after agentic and external acts (ledger
  order), in actor id order.
- **Inputs.** Only granted senses, own store, own draws and the clock: never
  truth, the future, another actor's store, wall time, wake cadence or a viewer.
- **Recording.** Mechanical departures, arrivals and goal outcomes are
  `provenance: mechanical`, never agent evidence. Agent acts are `agentic`
  and pinned as replay input, as `world.act` is today. How much crowd detail
  the ledger holds is set by `trip_detail` (see "Ledger detail").
- **Guarantee.** Same source, seed and pinned agentic inputs give a
  byte-identical canonical ledger. A world without goals, cohorts or policies
  runs exactly as today.

## Size cap

The browser cap is 1,048,576 UTF-16 code units; a map file does not count.
A cohort of 5,000 is a dozen lines, and derived walking removes the per-pair
route list, which grows with the square of the number of places. Run state
grows with moving members.

## Ledger detail

Recording every crowd trip would be about 40,000 events a day for 5,000
members. Recording detail is a level-of-detail setting beside `foot_detail`:
`navigation.trip_detail`, overridable per run (`simfile run --trip-detail
everyone`, planned).

- **`crowd` (default).** Departures, arrivals and goal outcomes are ledgered
  for players and named actors, and for crowd members only when the event
  falls inside a player's interest region (the region computation of
  `docs/FOOT_INTEREST.md`). The rest of the crowd appears as per-place counts
  in telemetry snapshots.
- **`everyone`.** Every member's departures, arrivals and goal outcomes are
  ledgered.

Like `foot_detail`, the setting never changes the run, only what is written.
Any member's exact trips can be recomputed by replaying from the seed and the
pinned agentic inputs. Each setting has its own byte-identical canonical
ledger, and the run manifest names the setting.

## YAML surface

All keys below are planned and must pass the schema's domain-noun lint and the
two-fixtures rule. `policies`, `actors`, `cohorts` and `instruments` are new
top-level sections; `places.<id>.at` and `movement.walk_speed` are new keys.

### A deterministic commuter group

```yaml
policies:
  punctual:
    kind: goal-seeker
    estimate: habit
    replan_after: 4m
cohorts:
  commuters:
    count: 800
    seed: commuters
    policy: punctual
    params:
      margin:
        uniform: [3m, 8m]
      walk_speed:
        normal: [1.34, 0.1]
    anchors:
      home: [oak, elm, canal]
      work: [works, library]
    goals:
      - at: work
        by: "09:00"
        early: 15m
        late: 5m
        stay: 8h
      - at: home
        not_before: "17:00"
```

### A stochastic tourist group

```yaml
instruments:
  planner:
    kind: route-planner
    latency: 5m
    refresh: 5m
policies:
  wandering:
    kind: goal-seeker
    estimate: planner
    planner: planner
    margin:
      normal: [10m, 5m]
    skip_planner: 0.3
cohorts:
  tourists:
    count: 300
    seed: tourists
    policy: wandering
    params:
      walk_speed:
        uniform: [0.9, 1.3]
      rain_tolerance:          # read against a granted weather sense
        uniform: [0.2, 0.9]
    anchors:
      base: [harbour-inn, canal-inn]
    goals:
      - at:
          museum: 3
          market: 2
        by:
          uniform: ["11:00", "14:00"]
        through: [park]
        stay:
          normal: [90m, 30m]
      - at: base
        not_before: "18:00"
```

### An LLM player with a goal

Simfile holds Ana's body; her mind (identity, persona, tools) is a Spawnfile
agent that reaches this body over the world server MCP.

```yaml
actors:
  ana:
    policy: agent
    walk_speed: 1.4
    goals:
      - at: works
        by: "09:00"
        late: 10m
        through: [park]
world:
  id: tram-street
  grants:
    ana:
      entity: entity:ana
      senses: [sense:agenda, sense:here, sense:instrument/planner]
      affordances: [affordance:go]
```

## Minimal migration

1. Give places map points (`places.<id>.at`) and set a walking speed; walk-only
   routes such as `oak-market` can go, or stay as overrides.
2. Turn each `fire: once` rule with `move` into a goal on the actor (the three
   `*-commutes` rules in `examples/tram-street`). Ride and private routes
   (`oak-works`) stay as overrides; `move` stays for story beats.

## Build order

Each slice is its own PR with tests beside the code.

1. **Derived walking.** Place points, `walk_speed`, derived walks. Tests: a
   derived walk equals a hand-written one; worlds without the keys trace
   byte-identically. *Done when* tram-street runs with its walk-only routes
   deleted and the same arrivals.
2. **Contract, goals, deterministic policy.** `actors`, `goal-seeker`, habit,
   goal events, `go` lowered to `move`; agents via the existing `--acts`
   driver. Tests: same situation, same act; ungranted senses refused; on-time,
   late and missed. *Done when* tram-street's commuters run from goals.
3. **Route planner.** Snapshots, latency, ride legs, query input on senses.
   Tests: no answer reads state newer than `now - latency`; answers recompute
   from the ledger. *Done when* on a closure day the planner user leaves
   earlier and the habit user arrives late.
4. **Delays, replanning, waypoints.** Tests: a missed tram makes a goal late;
   a closure triggers a detour; waypoints pass in order. *Done when* a replay
   shows a commuter rerouting around a closure.
5. **Stochastic policies and cohorts.** Counts, params, anchors, spreads,
   derived ids, lazy members, `trip_detail`. Tests: same seed, same day; prefix
   stability; cohorts draw independently; `crowd` and `everyone` give the same
   motion, and `crowd` is `everyone` filtered plus counts. *Done when* 5,000 members run in the browser
   from a file well under the cap.
6. **Live agents and modules.** Movement senses and `go` over MCP; Observerfile
   and TypeScript policies; promotion. Tests: a scripted MCP client meets a
   goal, recorded agentic and pinned on replay; a silent agent never stalls the
   clock; an Observerfile `goal-seeker` matches the built-in. *Done when* a
   Daimon player meets a goal in a composed run.

## Open questions

Resolved by the owner (2026-12-05):

- **Silent agents.** No fallback; the goal ends `goal.missed`.
- **Planner lookups.** Lookups that lead to a decision are ledgered and cited
  as the departure's cause.
- **Crowd events.** `trip_detail: crowd` by default, `everyone` per run.

Still open:

1. **Mode choice.** Does `goal-seeker` pick among planner options by time
   only, or by declared mode weights (weather add-on open question 4)?
2. **Soft waypoints.** Required only, or "the park, unless it costs ten
   minutes more"?
3. **Calendar.** The clock has phases but no weekdays; goals on some days need
   a calendar or day-of-run conditions.
4. **Kernel rules.** Cohorts wake the dormant entity-lifecycle primitive.
   Which two fixtures from different genres admit these keys?
