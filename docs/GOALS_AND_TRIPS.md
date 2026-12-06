# Goals, Trips and One Behavior Contract

Status: design. Slices 1 (derived walking), 2 (contract and goals), 3 (rule
of thumb and route planner), 4 (delays, replanning and waypoints) and 5
(cohorts and ledger detail) of the build order are built; see "Derived
routing and travel time" and "Built (slice 2)" to "Built (slice 5)". "What exists today" describes the code before them; everything
else is planned. It extends the movement reference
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
   when to leave from its own estimate (its rule of thumb refined by habit, or
   a route planner its world installs as an instrument, never the true future), and the trip can run late on the way.
   Trips may carry required waypoints. Walking routes come from the map and a
   walking speed; hand-written routes stay as overrides.

Known practice: a *policy* in reinforcement learning (deterministic or
stochastic) acting on partial senses (a *POMDP*); goals with arrival windows
are *departure time choice* in *activity-based models* (MATSim, ActivitySim).

## What exists today

- `routes` have `from`, `to`, a required `travel_ticks` and an optional
  `walk`, `ride` or `clearance` course (`src/schema/movement.ts`). A walk's
  pace is its length divided by `travel_ticks`; there is no walking speed.
- Departures come only from the rule action `move`, usually a `fire: once`
  rule on a clock condition (`examples/tram-street/Simfile`): a script.
- Trips already run late: crowd holds, closures, waiting for the next vehicle
  and a full standing place push `arrivalTick` back (`clearance-world.ts`,
  `step-tick.ts`, `scheduled-services.ts`). Services have no rider capacity.
- Walks take the shortest way between map points, with ordered `through`
  points. Places have only `label` and `kind`.
- `world.grants` gives a participant an entity, senses and affordances (0.1;
  in 0.2 a participant is an actor with an `entity`, see "One permission
  place" below); the
  world server serves `world_observe` (a sense address, no query input),
  `world_affordances` and `world_act` over JSON and MCP and refuses ungranted
  senses. The only live act is `variable:set` on a `fed_by` variable.
- One clock: sim time is `tick * sim_per_tick` and time of day is sim time
  modulo 24 hours (`src/runtime/clock.ts`). Draws use
  `SHA-256(run_seed:generator_id:tick:draw)`.
- Rules and probes take `event:` atoms with `actor`, `target` and `scope`
  filters (`src/schema/model.ts`).
- Event ids are `simfile:<run>:<seq>`; the emitter has a `stream_id` (the
  runtime writes `world`) and a per-stream `seq` (`src/ledger/stable.ts`).
  Stele checks contiguity per `(run, system, stream)` (`stele/src/seq.ts`).
- Identifiers match `[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*`. Foot interest regions
  exist only under `navigation.foot_spacing` (`src/runtime/foot-interest.ts`).

## The behavior contract

Every actor with goals has a **policy**. All three kinds get the same
situation, acts and **notices**. A policy receives one **situation**:

- `now`: the simulated time, tick and day.
- `senses`: its granted senses only, in the `simfile.numeric-observation.v1`
  form `world_observe` returns: `sense:agenda` (its goals and their state),
  `sense:here` (place, or transit with progress and hold reason) and wired
  instruments such as `sense:instrument/planner`.
- `notices`: what changed in those senses since it last decided.
- `affordances`: what it can do now, as `world_affordances` lists them.
- `store`: private memory between decisions (habit times, last plan).
  Mechanical only; an agent keeps its memory in Mneme.
- `draws`: stochastic policies only, a seeded stream.

It returns:

- **acts**, each the `world_act` envelope: affordance, target, typed input.
  Movement is `affordance:go` with `to` and optional `through`, `route`,
  `mode` and `lookup`; it lowers to the existing `move` path, so there is one
  engine.
- an optional **next decision time** ("ask me at 08:31"), and store updates.

How each actor kind plugs in:

| Kind | Declared as | Runs | Recorded as |
|---|---|---|---|
| Built-in mechanical | `policies.<id>.kind`, a closed, versioned set | In process, synchronous | Mechanical; re-derived on replay |
| Module | `policies.<id>.module`: an Observerfile or a TypeScript module | In process, synchronous | Mechanical; re-derived on replay |
| External agent | `policy: agent` | Its own runtime, through `world_observe` and `world_act` over MCP | Agentic; pinned as input on replay |

Observerfile maps cleanly (`sense`, `store`, `compute`, `act`, and `random()`
on the actor's stream). Mechanical policies read senses through the same grant
check as agents; a policy naming an ungranted sense is a validation error.

## Notices

A notice is a change in a granted sense: a new or changed goal, arrival, a
hold starting or ending with its reason, a new planner snapshot, a waypoint
passed, a requested decision time reached. Notices come only from senses, so
an actor learns of a closure when its senses show it: held at the closed way
(`sense:here`), or through a planner snapshot after the planner's latency.
Nothing tells any actor about a closure "ahead" that it cannot sense.

- A mechanical policy is asked on each notice and at its requested time;
  actors with nothing due cost nothing (known practice: *discrete-event
  scheduling*).
- An agent gets the same notices, queued in `sense:agenda` and read when it
  observes. Simfile never wakes an agent (DESIGN rule 7); its runtime wakes
  on its own schedule, and reaction speed is part of its cognition.

## Goals and time

A goal is a place and a time, held by the actor, never a departure order:
`at` (a place, a cohort anchor such as `work`, or weighted places), `by`,
`early`, `late`, `give_up`, `not_before`, `days`, `through` (required
waypoints, in order) and `stay` (how long to remain). A goal's `at` names a
place id; `places.<id>.at` names a map point. The two keys share a word, not
a kind of value.

- **One world clock**, Simfile's `clock`. Day `d` is
  `floor(sim_time / 24h)`; clock times (`"09:00"`) are times of day.
- **Recurrence.** Goals repeat daily. `days: {every: 7, on: [0, 1, 2, 3, 4]}`
  keeps days with `d mod every` in `on`; the schema names no weekdays.
- **Instances.** A goal opens one instance per active day: at `not_before`,
  else when the day's previous goal ends (arrival plus `stay`), else at 00:00.
  Its deadline is that day's `by`, or the next day's when `by` comes before
  the goal's own opening time (`not_before`, else 00:00), so "home by 01:00,
  not before 23:00" crosses midnight. A late previous goal never rolls a
  goal to the next day (owner decision, 2026-12-05): if the opening comes
  after `by`, the actor leaves as soon as it can and the goal ends late, or
  missed at `by + give_up`.
- **Outcomes.** Arriving in `[by - early, by + late]` is `goal.met`; after
  `by + late` but before `by + give_up` is `goal.late` (minutes late); still
  open at `by + give_up` ends `goal.missed`, an arrival at exactly that
  moment included. `give_up` (at least `late`,
  default 1h) means a silent agent's goal always ends. A trip under way
  continues; only the goal closes.
- **Draw keys** carry the day:
  `SHA-256(run_seed:goal:<cohort>:<index>:<goal>:<day>:<key>)`.

Known practice: *schedule delay* cost (Vickrey, Small), the early and late
penalties MATSim scores plans with.

## Values, ranges and bounds

- A field's declared type picks the parser for it and its range arguments:
  durations (`8m`, `1.5h`), clock times (`"11:00"`, read as seconds of the
  day) or numbers. A range mixing forms is rejected.
- Ranges use the frozen distributions (`uniform`, `normal`, `exponential`).
  Every drawn value is clamped to the field's declared bounds (stays and
  margins at least 0, `walk_speed` within 0.3 to 3 m/s), so no draw is
  negative or zero. A new shape (lognormal) would need a spec bump.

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

**Rule of thumb first** (owner decision, 2026-12-06). A journey planner is a
technology level, not a given: a Roman world has none, and people know "it
takes about an hour, leave around eight". The default estimate is the
actor's own rule of thumb, an authored typical duration on the goal (`takes`)
with its own error, refined by experience; never truth. A planner exists only
where a world installs one as an instrument, only actors wired to it can ask
it, and worlds install planners of different quality (`latency`, `refresh`,
`error`), as with weather instruments.

**Habit** is the actor's own experience: a smoothed travel time per origin
and goal in its store, updated on arrival, starting from the goal's rule of
thumb, else the free-flow time on the (static, public) map. Known practice: *day-to-day
learning*; MATSim re-runs whole days, here an actor learns within one run.

**Mode choice** (owner decision, 2026-12-05) weighs declared mode
preferences, not travel time only: `goal_seeker` takes `modes`, a preference
per mode (`{tram: 2, walk: 1}`, unlisted 1, `0` never), and picks the way
whose estimate divided by its preference is least. Weather joins the weighing
later, as the weather add-on's open question 4 asks. Known practice:
*generalized cost* in mode choice.

## The route planner as an instrument

A route planner is a world service, like the weather add-on's stations. Known
practice: *journey planners* (OpenTripPlanner), built on RAPTOR or the
Connection Scan Algorithm for timetabled legs.

- **Knows** the map, walking speeds, declared stops and timetables
  (`dwell_ticks`, `travel_ticks`, hours) and closures older than its
  `latency`. It never knows crowds, live vehicle positions or the future.
- **Quality.** Its error is what it does not model: crowds, holds, skipped
  stops, fresh closures. Optional `error` noise draws from
  `SHA-256(run_seed:<instrument>:<snapshot seq>:<query hash>:<draw>)`, so the
  same query against the same snapshot always gets the same answer, and
  adding a planner changes no other draw.
- **Cost.** Answers are cached per snapshot and query; a new snapshot is a
  notice, so a policy re-asks at most once per `refresh`, and members with
  the same query share one answer.
- **Recorded.** Every `refresh` it publishes what it knows as one mechanical
  ledger event, `instrument.published`, naming the tick it sampled. An answer
  (legs, departure time, duration for `from`, `to`, `through`, `arrive_by`)
  is a pure function of that snapshot and the query and carries a lookup id.
  A lookup that leads to a decision is recorded: when a `go` act (agents pass
  `lookup`) or a mechanical departure names the lookup, the world first
  ledgers `instrument.answered` (query, answer, snapshot event) in the trip's
  stream (so a crowd trip's lookup is withheld with it under `crowd`) and the
  departure cites it as its cause. Lookups that lead nowhere stay unrecorded,
  per the ambient rule. A lookup id is valid until two snapshots later; an
  act citing an expired one still moves, without the cause, and its result
  says `lookup_expired`.
- **Wired** as `sense:instrument/<id>`, granted like any sense, reached by
  agents over the world server MCP. Queries need a bounded, schema-checked
  `input` on `world_observe` for senses that declare one (planned).

## Built (slice 3)

**Rule of thumb.** A goal's `takes` is a duration or `{about, error}`; the
`goal_seeker` (default `estimate: habit`) takes it as its belief about the
trip as it usually makes it (the way the map makes best for it, by free-flow
time over mode preference) and believes every other way in proportion to the
map's free-flow times, so a rule of thumb never makes all ways look alike.
The belief is off by a uniform draw of up to `error` either way, keyed
`run_seed:goal:<actor>:<goal>:thumb` (once per actor and goal, no day:
a belief, not a daily mood). The agenda shows `takes` (in seconds) to agents
too. Without `takes` the habit starts from the map's free-flow time, as in
slice 2. `fixtures/maps/rule-of-thumb` is a town with no planner where one
neighbour is early, one late until habit corrects her, and one off by its
own draw.

**Route planner.**
`instruments` with the one kind `route_planner` (`latency`, `refresh`,
`error`), `estimate: planner` on `goal_seeker`, the `sense:instrument/<id>`
grant, the query input on `observe` and `lookup` on `go`, all optional and
present only in a world that installs a planner, run in
`src/runtime/route-planner.ts`, `planner-search.ts` and
`planner-timetable.ts`; the reference is
`website/src/content/docs/reference/goals.md#route-planners`. The fixture
`fixtures/maps/closure-day` is the "done when": on a closure day the planner
user leaves 14 minutes earlier and arrives on time, the habit user late.
Decisions the design left open:

- **Names.** The kind is `route_planner`, snake_case like `goal_seeker`.
  `latency` defaults to `0s`; `refresh` is required and more than `0s`; both
  round up to whole ticks.
- **Snapshots** are published every `refresh` ticks from tick 0, after the
  tick's closures change, numbered from 1, and carry `published_tick`,
  `sampled_tick` (`latency` earlier) and the `closed` sections then. A sample
  before tick 0 knows the map as declared. A snapshot holds only closures:
  the map, speeds, stops, timetables and hours are static and public.
- **Query.** `{from?, to, arrive_by?, depart_at?, mode?}`, times in simulated
  seconds like the agenda. `from` defaults to where the asker stands;
  `depart_at` (added) defaults to now, so an `arrive_by` answer does not
  depend on when it was asked. `mode` keeps a journey to ways of that mode and
  walks. The asker's own `walk_speed` and standing spots (where they differ
  from the place points) are part of the hashed query, so members with the
  same speed and spots share answers. `through` waits for slice 4.
- **Answers.** Latest departure for `arrive_by`, else earliest arrival; ties
  go to fewer legs, then way ids. Legs are ways between places (a journey
  may change at a place; a change costs one tick, the tick in which the
  traveller arrives and decides); a ride leg is access, timetable wait,
  ride (dwells included) and exit, from each body's declared start and the
  line's `dwell_ticks` and `travel_ticks`. Declared routes take their
  `travel_ticks`; derived walks take the shortest way open in the snapshot.
- **Error** is one draw per answer, key
  `run_seed:<instrument>:<snapshot>:<sha256 of the canonical query>:0`,
  moving the journey's duration by up to `error` either way (at least one
  tick). Legs keep the model's times; `error` reports the shift.
- **goal_seeker with a planner** asks once per mode it prefers and picks the
  least lead time divided by the preference of the journey's first ridden
  mode, in-time journeys before late ones; it names the first leg's way and
  cites the lookup. No answer falls back on habit. `skip_planner` is not
  built.
- **Recording.** `instrument.answered` has the asker as actor, the planner
  as target and the trip's origin as scope, carries `lookup`, `snapshot`,
  `tick`, `query` and `answer`, and is caused by the snapshot's
  `instrument.published`. The departure cites it (after the agent's
  `world.act`, or the tick's `clock.sync`) and carries `lookup`.
- **Lookup ids** are `<instrument>:<snapshot>:<first 16 hex of the query
  hash>`. An agent cites one with the canonical `query` its observation
  returned (`go` input `{lookup, query}`, both or neither); the world
  recomputes the answer from that query and the lookup's snapshot at the
  act's tick and never reads what anyone else asked, so the same seed and
  acts give the same bytes. A citation is bound to its asker and its go: a
  query whose walking speed or spots are not the actor's, a query that does
  not hash to the id, or an answer whose first leg does not go where the go
  goes by the way it names is refused at its tick `lookup_mismatch`. A
  planner keeps its current and previous snapshots; a citation of an older
  one still moves, without the cause, and its act result carries `warning:
  lookup_expired`. A lookup id naming a planner the agent is not granted is
  refused `invalid_input`. Answers are cached per snapshot, at most 256 per
  asker; the cache only saves work. Mechanical acts carry their answer.
- **Late planner users** ask for a journey leaving at the tick their act
  lands, so they leave at the tick their answer departs.
- **Queries** naming a mode no way in the world has are `invalid_input`.
- **Agents** query through `observe(actor, sense, since?, input?)`, whose
  "now" is the next tick, where an act would land.

## On the way: delays and replanning

Delays come from the engine that exists: crowd holds, closures, waiting for
the next vehicle, a full standing place. Each shows in `sense:here` with its
reason and wait time, and so becomes a notice. A policy keeps going or acts
`go` again from where it stands; the engine already detours at the next
junction once a walker is held at a closure. Known practice: *within-day
replanning* (MATSim).

**Waypoints.** `through` lists places to pass, in order; each leg is routed
and joined as walks already do. Noopolis writes it only for actors who hold
the preference.

**Soft waypoints** (owner decision, 2026-12-05) sit beside required ones: a
place passed unless it costs more than a stated detour. A `through` entry
is a place (required) or `{at: <place>, detour: <duration>}` (soft), as in
`through: [market, {at: park, detour: 10m}]`, "through the market, and through
the park unless that costs more than ten minutes". The planner compares the
way with and without the soft place.

## Built (slice 4)

Delays, replanning and waypoints run in `src/runtime/replan.ts`,
`derived-walk.ts` (`joinWalk`, `resolveThrough`), `goal-seeker.ts` and
`scheduled-services.ts`; the reference is
`website/src/content/docs/reference/goals.md#waypoints` and `#on-the-way`.
`fixtures/maps/reroute` is the "done when": two walkers held at a bridge
that closed behind them turn back and take the cart, and the replayed
viewer samples show them walk out, stop at the bridge and walk back.
Decisions the design left open:

- **Full vehicles.** Services gain `capacity`, riders per body (default: no
  limit). Riders board in the order they set out; one left at the stop
  senses the hold `full` while the full vehicle stands there, `waiting`
  again once it leaves. A missed vehicle needs nothing new: the rider waits
  for the next, and its goal can end late.
- **Replanning is opted into** so old worlds keep their bytes: a go mid-way
  carries `replan: true` (agents send it; a `goal_seeker` with its own
  `replan: true` does), and without it is refused `already_travelling` as
  before. `fixtures/maps/reroute` without the opt-in runs byte-identical to
  the engine before slice 4.
- **Replanning is `go` again**, for every actor kind, and only from what it
  senses. A go from an actor on foot (walking alone, walking to its stop or
  waiting there with a walking `access` course) leaves its way at the node
  of its way nearest where it stands, stepping there from its pose, and
  walks the map's shortest way, through any waypoints, to the place named.
  A rider aboard, a traveller on a shared walk or one with no walking course
  cannot (`already_travelling`), and only a walk can start mid-way. A walker
  already standing where it is going takes one still tick.
- **`presence.rerouted`** is a new mechanical event kind (`agent`, `from` the
  trip's origin, `to`, `tick`, `route: walk`, `hold`, `through`, `at`),
  caused like a departure and, when a closure held the walker, by the
  `navigation.closed` event of each closed section on the rest of its way. The trip keeps its origin and teaches no habit. A lookup
  cited by a go mid-way is not recorded.
- **The goal_seeker's replanning.** Held `blocked` (a closure the engine
  found no way around), it turns back to its origin when the map offers
  another way from there; held `full`, it walks on from the stop when the
  map offers a walk. Either way it avoids the failed way (origin,
  destination and way id) until that goal instance ends. `crowded`, `waiting` and the other
  holds it sits out. Without another way it waits, as before.
- **Waypoints** are walks only: a declared route passes none, so `through`
  beside any `route` but `walk` is refused `unknown_route`, and an empty or
  malformed list `invalid_input`. Each waypoint is the actor's spot there.
  Soft waypoints are settled in order, each kept when the walk through it,
  the ones kept before it and every later required one is at most `detour`
  longer than without it, divided by the walker's speed; the world settles
  them on the map as declared, a planner on its snapshot (the answer's leg
  lists those kept). Goal outcomes do not check waypoints: a goal_seeker
  always walks them. A goal's habit with waypoints is kept under its own
  key. The agenda shows `through`; `sense:here` lists those `passed`, and
  each passed is a `here.passed` notice. The departure records the kept
  waypoints as `through`.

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

Precedence, per leg (a `through` splits a trip into legs): a `route` named on
`go`, else a declared route for that pair and mode, else a derived walk or
ride. A named route must pass the waypoints, or the act is rejected. Speed:
the member's drawn `walk_speed`, else the cohort's, else `movement`'s; it
applies only to derived walks. The planner uses the asking actor's own speed
(passed in the query, not truth) and each declared route's `travel_ticks`.

**Built (slice 1).** `places.<id>.at`, top-level `movement.walk_speed` and
`actors.<id>.walk_speed` (an actor holds only its speed until slice 2). With
no route named and none declared for the pair, a `move` walks the shortest
way from where the actor stands at its place to where it will stand at the
other: its `foot_places` spot there, else its `foot_starts` spot at its
starting place, else the place's point. A party takes its slowest member's
time, each on its own way. A world with no walking speed derives nothing and
runs byte-identical to before. Reference:
`website/src/content/docs/reference/navigation.md#walks-without-routes`.

## Built (slice 2)

`actors`, `policies` (`goal_seeker`), goals with the time model, notices,
habit and `affordance:go` run in `src/runtime/goal-*.ts`; the reference is
`website/src/content/docs/reference/goals.md`. Decisions the design left open:

- **Start.** A named actor starts from `presence`; `start` stays the cohort
  key.
- **Grants.** An actor's contract grants were `actors.<id>.grants`
  (`senses`, `affordances`), the actor form of a cohort's `grants`, checked
  against the closed sets `sense:agenda`, `sense:here` and `affordance:go`,
  beside `world.grants` for the world server. Two grant systems diverged; 0.2
  merged them (see "One permission place").
- **Agents.** An agent sends `go` as a queued world act
  (`"action": "affordance:go"`, `input: {to, route?, mode?}`) through
  `--acts` or the browser's `step(acts)`; it reads senses through the
  session's `observe(actor, sense, since?)`. The world server's MCP binding
  waits for slice 6.
- **Go input** is strict: `to`, `route` and `mode` only. `through` and
  `lookup` are reserved for slices 3 and 4 and refused until built, like any
  unknown key (`invalid_input`). Ingestion refuses `not_authorized` (not an
  agent granted `affordance:go`), `unknown_place` and `unknown_route`. A go
  that cannot start at its tick is refused then, with no ledger event:
  `already_travelling`, `already_there`, `unknown_mode` or `no_way`. A
  mechanical policy whose act is refused is asked again at the end of that
  tick and told which way was refused, so it tries another.
- **Way ids.** `route` names one way exactly: a declared route by its id, or
  `walk` for the walk derived from the map (so, in a world with policies,
  no route may be called `walk`). A `goal_seeker` acts with the way id it chose, so the way
  travelled is the way chosen and the habit it learns. `mode` takes the first
  way of that mode, declared routes first.
- **Notices** are the closed kinds `goal.added`, `goal.opened`, `goal.met`,
  `goal.late`, `goal.missed`, `here.left`, `here.arrived`, `here.held` and
  `here.moving`, found by comparing two readings of granted senses; progress
  is read, never noticed. A requested decision time is the situation's `due`
  flag, not a notice. An agent's notices are numbered and kept, the last 256;
  reading never removes them, each reader passes its own cursor (`since`),
  and a reader that fell behind the kept ones is told how many it `lost`.
- **Timing.** Mechanical policies first decide at the end of tick 0, so
  their earliest departure is tick 1. Departures cite that tick's
  `clock.sync`; agent departures cite their `world.act`.
- **Windows.** `early` caps how far ahead an actor leaves (margin at most
  `early`); arriving before `by - early` still counts as `goal.met`. A goal
  without `by` is left for as soon as it opens, is met on arrival, and gives
  up `give_up` after opening. A goal that opens where the actor stands is met
  at once.
- **Ways.** The options a `goal_seeker` weighs are the declared routes for
  the pair, in id order, then the derived walk (mode `walk`); a declared
  route's mode is its `mode`, its line's mode, `walk` for a walk, else
  `route`. Habit is kept per origin, destination and way id.
- **Checks.** A policy preferring a mode no way in the world has, or giving
  every mode 0, is an error, as is a uniform margin running from larger to
  smaller. An agent with goals but no `affordance:go`, and a goal with no
  declared route or derived walk to its place, are warnings, like a rule move
  with no route.
- **Names.** Built-in policy kinds are snake_case like other enum values:
  `goal_seeker`.
- **Draws.** A stochastic margin draws
  `SHA-256(run_seed:goal:<actor>:<goal>:<day>:margin)`: the named-actor form
  of the cohort key.

## Cohorts

A cohort is a group with a count, a seed, a start, an access set and a mechanical
policy. No member is written in the file.

- **Member ids** are `<cohort>.<index>` (`commuters.1432`). The dot is outside
  the identifier grammar, so a member id can never collide with a declared
  actor; event filters (`actor:` is free text) accept it. Members are ordered
  by cohort id, then numeric index. `seed` names the cohort's draw streams
  (default: its id).
- **Start.** `start` names the anchor each member is at on day 0 (default: the
  first anchor), the cohort form of `presence`.
- **Access.** `access` names the set of senses and affordances every member
  holds (`senses` and `affordances` on the cohort add to it), checked against
  its policy like an actor's; each member's entity is its member id.
- **Parameters.** Every policy declares a bounded parameter schema. `params`
  must match it: unknown parameters are rejected. A range (`uniform`,
  `normal`) is drawn once per member, so 800 commuters get 800 margins from
  one line.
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
| Promoted member | Its body continues as a new actor (see "Promotion") | A new agent whose memory is seeded from the member's recomputed history |

- For crowds, traits become plain numbers and places: a rain dislike becomes a
  module policy's `rain_tolerance: 0.8`; "bartender" becomes a `work` anchor
  on bar places, a night-shift goal and bar places for outings.
- For players, the same traits also become Spawnfile identity text.
- Simfile never sees trait names, only cohorts with numeric parameters;
  expanding people from a seed at run time keeps worlds under the size cap.

Known practice: *crowd archetypes* versus *hero characters* in game crowd
systems, with *cognitive level of detail* deciding who gets a mind.

## Promotion

A crowd member becomes a player at a tick.

- **Before a run**, Noopolis writes an actor (`anouk`) with
  `from: commuters.1432`; the cohort skips that index and the actor keeps the
  member's setup draws. There is no history.
- **During a run**, promotion is an external input event, `actor.promoted`
  (`member`, new `actor` id, tick), pinned on replay. At that tick Simfile
  recomputes the member's trips so far from the seed and pinned inputs into
  the run's exports, and ledgers the member's habit store and a digest of that
  history with the event. The body then moves as the new actor in `world`.
- Spawnfile seeds the agent's memory from that export through Mneme; Simfile
  never writes memory.

## Built (slice 5)

Cohorts and ledger detail run in `src/schema/cohorts.ts` (schema, member ids,
parameter schemas), `cohorts-semantic.ts`, `event-atoms.ts`,
`src/runtime/cohort-members.ts` (setup and per-day draws),
`goal-actors.ts` (engine actors and the due-time queue), `goal-engine.ts`,
`trip-streams.ts` (stream assignment) and `run-streams.ts` (manifest
declarations); the reference is
`website/src/content/docs/reference/goals.md#cohorts` and `#ledger-detail`.
`examples/small-town` is now forty residents in one cohort beside four named
people, 99 lines against 121 for its ten hand-written residents. Decisions the
design left open:

- **Member ids** are `<cohort>.<index>`, index from 0, as designed: the dot is
  outside the identifier grammar, so no named id can collide, and every place
  a member id travels (event `actor`, sense reads, draw keys) is free text. A
  presence id of member form is refused. Promotion (slice 6) continues the
  same body under a new actor id, so no address grammar has to admit it.
- **Order.** Named actors first, by id, then members by cohort id and index,
  in settling, deciding and landing acts.
- **Parameters.** `goal_seeker` declares `margin` (fixed for the member,
  replacing the policy's), `walk_speed` and `learn`; `skip_planner` is not
  built and so refused like any unknown parameter. Values are fixed or one of
  the frozen distributions, read in the field's form; a normal's spread of a
  time of day is a duration. Drawn durations and times round to whole
  seconds.
- **Anchors** may not share a place's id, so `at: work` is never ambiguous; a
  goal's weighted `at` is drawn per member per day. Cohorts may not share a
  `seed`.
- **At rest is indoors.** A member holds no presence, transit or foot state
  at rest: it takes up presence only to set out and leaves it on arrival. Its
  walks end indoors (no spot kept on the street) and, with `foot_spacing`, it
  waits indoors at the place's point until there is room to step out. A
  member never emits a tick-0 `presence.arrived`.
- **Due-time queue.** Named actors are read every tick as before; members
  sit in a tick-bucketed queue and are woken only for an agenda change (the
  next day's goals, an opening, a give-up), a decision time they asked for, a
  snapshot of a planner they are wired to, an arrival, or while travelling.
  Waking early is always safe (a reading with no change gives no notice), and
  a differential test runs the same world reading every member every tick
  (`diagnostics.wakeEveryMember`) and requires the same events.
- **Next day's goals.** A named actor's agenda makes the next day's instances
  at midnight; a member's at its own time of the day before (a golden-ratio
  spread of its index), so a cohort does not wake all at once at midnight.
  Goals still open at their own times.
- **Streams.** A trip's stream is chosen at its departure and holds through
  the tick it arrives in. Beside the three conditions, a trip is recorded when
  it rides a vehicle (riders share its capacity and hold it at stops) and,
  with `foot_spacing` in a world where a named person moves, when it walks
  (bodies meet); condition 2 reads origin and destination, condition 3 also
  waypoints and every place the member's goals can name, since a goal can end
  during the trip. A member's goal outcome with no trip under way is judged on
  its own place. Condition 1 (`with`) never applies, as members travel alone
  and rules may not move them. A crowd event never causes a world event: the
  ledger validator checks every cause against its own stream, so a written
  ledger that cited a withheld stream fails to write.
- **Manifest.** `streams` lists written and withheld streams as Stele
  `noopolis.causal-stream-final.v1` records; a withheld one adds the sha256 of
  its canonical JSONL, and `recompute` pins the engine version and a digest of
  its build, the source and map digests, seed, ticks, the acts digest and
  `--trip-detail everyone` into a directory of its own;
  `simfile verify-streams <run> <recompute>` checks it.
- **Samples** never name a withheld member: recorded samples leave out its
  transit and its place among a vehicle's passengers, and the viewer gives no
  member an `agent:` scope. The run writer streams the ledger (validating line
  by line), the telemetry and the viewer trace.
- **Browser** steps hand back the recorded view (crowd counts in
  `sample.crowd`, crowd-trip transit left out under `crowd`), equal to what
  the CLI writes; `tripDetail: everyone` hands back every event.
- **Cost.** Planner walk lengths are shared across walking speeds; derived
  walks share node-to-node ways across riders; foot-space cells are numeric
  and queries allocate nothing; SHA-256 reuses its buffers.

**Benchmark** (`node dist/scripts/cohort-benchmark.js`, Node 22, Apple
silicon; guarded by `src/browser/cohortBenchmark.test.ts`): the small town at
one minute a tick for two days and an hour (past two midnights), residents
scaled into two cohorts (a tenth asking a route planner), walkers without
`foot_spacing`. Its Simfile is 4.8 kB at any count.

| Members | Entry | ms per tick (mean, median, p99) | Peak tick (tick 0 / after) | Midnights | Live heap | Peak RSS | Ledger (crowd / everyone) |
|---|---|---|---|---|---|---|---|
| 1,000 | browser | 1.5, 1.4, 5.3 | 35 ms (tick 930) | 8, 10 ms | 21 MB | 182 MB | |
| 1,000 | CLI | 1.7 (with writing) | | | 89 MB | 262 MB | 7.2 / 8.6 MB |
| 5,000 | browser | 3.4, 1.8, 23.9 | 112 / 46 ms | 44, 46 ms | 42 MB | 305 MB | |
| 5,000 | CLI | 4.7 (with writing) | | | 190 MB | 681 MB | 31.1 / 37.6 MB |

Tick 0 is every member's first decision; at midnight the work goals, which
have no `not_before`, open for every member at once. The crowd ledger keeps
most trips because the four named people stand at the homes and works most
residents use (condition 2). With `foot_spacing` the cost is crowd physics, not the
cohort: the same day with 1,000 bodily-spaced walkers took 179 ms per tick in
the browser (peak 518 ms), as up to 865 of them queue at doors and crowd the
few streets of a town this small, where interest regions at one minute a tick
cover the whole town. Whether crowd members should keep bodily spacing against each other is settled
under [Observer-driven crowd detail](#observer-driven-crowd-detail).

## Observer-driven crowd detail

Owner decision (2026-12-06): thousands of cohort members stay cheap away from
observers and run at full physical detail where an in-world observer can notice
them. Named (non-cohort) actors always keep full physical spacing under
`foot_spacing`; a world without cohorts runs byte-identically to before.

- **In-world observers.** Full physical detail (bodily spacing, door and
  platform queues, passage claims, capacity contact) applies to cohort members
  within `detail_radius` of:
  1. **Named actors**: any actor with its own policy, mind or declared presence
     (not a cohort member), at its current pose or standing spot, and at the
     stop it is walking to, waiting at or alighting at.
  2. **Watched places and stops**: any place, stop or body measured by a rule,
     generator, probe (`event:` atoms or referenced variables scoped to a
     place), marker scope, or granted sense (`sense:<place>` on a declared
     actor). A cohort member named directly by an `event:` atom's `actor` is
     also detailed.
- **Coarse crowds.** Outside every observer zone under the default
  `navigation.foot_detail: adaptive`, cohort members skip `FootTraffic`
  spacing work: they advance along their routes on schedule, respect closures
  and vehicle `capacity`, keep their trips, timings and per-place counts, and
  pass through each other without reserving space or blocking doors. Setting
  `navigation.foot_detail: full` forces full spacing for every cohort member
  everywhere.
- **Promotion and demotion.** At the start of each tick, before foot traffic
  steps, observer zones are derived solely from the world file and current run
  state. Cohort walkers whose next-tick path meets an observer zone attach to
  `FootTraffic` in full detail; those leaving every zone detach back to coarse.
  A waiting rider at a stop that becomes observed takes a physical spot along
  its approach.
- **Detail radius.** Optional `navigation.detail_radius` (Simfile 0.2, in
  metres, nonnegative, requires `foot_spacing`) sets the radius around each
  observer pose and watched place. It defaults to `30 * foot_spacing` (about
  19.5 m at `foot_spacing: 0.65`), with a minimum body-contact margin of
  `3 * foot_spacing`.
- **Ledger streams.** Under `foot_detail: adaptive`, walking crowd trips are
  recorded in `world` only when they ride a vehicle, touch a named actor's
  place, match a reactive event atom, or start or end in an observer zone;
  unobserved coarse walks stay in `cohort:<id>`. Under `foot_detail: full`,
  every walking crowd trip stays in `world` when a named body can move.
- **Viewer placement.** The viewer camera never enters the simulation or
  changes a ledger. In `simfile view`, crowd counts (`sample.crowd`) and the
  run seed feed a viewer-only placement pass that positions visible crowd
  members on demand for drawing inside the current camera bounds.
- **Benchmark.** `src/browser/crowdDetailBenchmark.test.ts` runs 5,000 cohort
  members with `foot_spacing: 0.65` across a ten-district town in
  `simfile/browser` for 1,440 ticks (one observer in district 0 among local
  commuters, 4,800 distant commuters coarse) with median-relative per-tick
  budgets (~0.69 ms mean/tick across the full day vs 62.74 ms/tick over the
  first 483 ticks before observer-driven detail).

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
  `provenance: mechanical`, never agent evidence. Replay pins every agentic
  and external input (agent acts, promotions, live data such as an outside
  weather feed) and re-derives the rest.
- **Modules are trusted.** Observerfile and TypeScript policies run in
  process under the world-surface guards (frozen input, synchronous return,
  validated output), which are not a sandbox: their purity is the author's
  responsibility, as with `dynamics` providers.
- **Guarantee.** Same source, seed and pinned inputs give a byte-identical
  canonical ledger for each `trip_detail` setting. A world without goals,
  cohorts or policies runs exactly as today.

## Ledger detail

A cohort of 5,000 is a dozen lines against the 1 MiB browser cap, and
derived walking removes the per-pair route list. But recording every crowd
trip would be about 40,000 events a day. `navigation.trip_detail`, beside
`foot_detail`, chooses how much is persisted; a run can override it
(`simfile run --trip-detail everyone`, planned). Like `foot_detail`, it
never changes what happens in the run.

**Every event exists in the run.** Rules and probes see every event, with the
same id, in both settings. `trip_detail` only decides what is written.

**Streams.** Each event goes to one emitter stream, chosen when its trip
starts and the same in both settings:

- `world` (as today): everything that is not a crowd trip, plus every
  **recorded trip**.
- `cohort:<id>`, one per cohort: all other crowd trips.

A crowd trip is a **recorded trip**, whole (lookups, departure, holds,
arrival, goal outcome; never an arrival without its departure), when at its
departure:

1. it rides with a player or named actor (`with`), or
2. its origin or destination is a place where a player or named actor is, or
   is travelling to or from, or
3. any of its event kinds and fields could match an `event:` atom of any rule
   or probe (a static check at load time).

This uses places, not foot interest regions, so it works without
`foot_spacing`. Condition 3 puts anything a rule or probe can react to, and
so anything a rule firing can cite, in `world`. An unfiltered atom (`event: presence.arrived` with no `target`) makes every
crowd trip recorded; validation warns about it.

**Settings.**

- `crowd` (default): `world` is written; `cohort:*` streams are withheld. The
  crowd appears as per-place counts in telemetry snapshots.
- `everyone`: every stream is written.

**Ids and gaps.** Each stream has its own contiguous `seq`, as CAUSAL.md
allows. `world` keeps today's ids (`simfile:<run>:<seq>`); other streams use
`simfile:<run>:<stream>:<seq>`. Because streams are assigned the same way in
both settings, `world` is byte-identical between them, and a withheld stream
is absent as a whole, never gapped. The run manifest lists each withheld
stream with its final `seq` and the recompute recipe (source hash, seed,
pinned inputs, `--trip-detail everyone`), so a reader sees a declared
omission. Evidence from a `crowd` run matches an `everyone` recompute id for
id.

## Fit with the design rules

- **Rule 2 (seven primitives).** Goals, policies and cohorts are a movement
  module over existing places, routes and rules, like the space module; cohort
  members are the first writer of the dormant entity-lifecycle primitive
  (spawned on first departure). Rule 3 still applies: two fixtures from
  different genres before any key ships.
- **Rule 4 (no general-purpose language).** Module policies live outside the
  Simfile, referenced by path like `dynamics`; the Simfile itself gains no
  code. Policy and cohort draws are declared seeded streams built exactly like
  generator streams; rule 4's "randomness only from stochastic generators"
  is widened to "only from declared seeded streams".
- **Rule 5 (no authored interiority).** Goals are world-facing commitments
  (where, by when); habit is a travel-time number; parameters are numbers.
  Built-in policy parameters use neutral names (`margin`, `skip_planner`);
  names like `rain_tolerance` exist only in authored module schemas, like
  variable ids.
- **Rule 10 (frozen vocabularies).** Built-in policy kinds and their parameter
  schemas, goal outcome kinds, notice kinds, `trip_detail` values and the new
  event kinds are closed and versioned.

## YAML surface

All keys below are planned and must pass the schema's domain-noun lint and the
two-fixtures rule. `policies`, `actors`, `cohorts` and `instruments` are new
top-level sections; `places.<id>.at`, `movement.walk_speed` and
`navigation.trip_detail` are new keys.

### A deterministic commuter group

```yaml
access:
  commuter:
    senses: [sense:agenda, sense:here]
    affordances: [affordance:go]
policies:
  punctual:
    kind: goal_seeker
    estimate: habit
cohorts:
  commuters:
    count: 800
    policy: punctual
    start: home
    access: commuter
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
        days:
          every: 7
          on: [0, 1, 2, 3, 4]
      - at: home
        not_before: "17:00"
```

### A stochastic tourist group

```yaml
instruments:
  planner:
    kind: route_planner
    latency: 5m
    refresh: 5m
policies:
  wandering:
    kind: goal_seeker
    estimate: planner
    planner: planner
cohorts:
  tourists:
    count: 300
    policy: wandering
    start: base
    access: commuter
    senses: [sense:instrument/planner]
    params:
      margin:
        normal: [10m, 5m]
      skip_planner: 0.3
      walk_speed:
        uniform: [0.9, 1.3]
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
agent that reaches this body over the world server MCP. An actor starts from
`presence`, and everything it may sense and do is written on it, once: its
`entity` seats it in the world server, which reads the same grants (the MCP
binding is slice 6).

```yaml
presence:
  ana: oak
actors:
  ana:
    policy: agent
    entity: entity:ana
    walk_speed: 1.4
    senses: [sense:agenda, sense:here, sense:instrument/planner]
    affordances: [affordance:go]
    goals:
      - at: works
        by: "09:00"
        late: 10m
        give_up: 1h
        through: [park]
world:
  id: tram-street
```

## One permission place (0.2)

0.1 grew two grant systems: an actor's or cohort's `grants` for the goal
engine, and `world.grants` for the world server. They diverged, so Simfile 0.2
keeps one (`CHANGELOG.md`):

- Every sense and affordance is written on an actor or a cohort: its own
  `senses` and `affordances`, added to a named `access` set it may name. Access
  sets replace YAML anchors for shared grants.
- An AI agent is an actor: `policy: agent`, with an `entity` when the world
  server seats it. With a presence it has a body the engine moves; without one
  it is a mind, holds no goals, and needs an entity.
- The goal engine serves `sense:agenda`, `sense:here`,
  `sense:instrument/<id>` and `affordance:go`; every other reference is a
  world-surface resource the world server serves to an actor with an entity.
  A cohort never holds one.
- The world server, MCP observe and act, run records, observe reports and the
  goal engine all read the actors (`src/schema/access.ts`). `world.grants` and
  holder `grants` are refused in 0.2.
- 0.1 files still read, lowered to 0.2 as they are read, and run to the same
  bytes. `simfile migrate` rewrites one as 0.2, and `--check` guards CI.
- `examples/ants` proves the goal keys outside towns: desert ants forage from a
  nest to weighted food sources with nothing but places, a map, a cohort with
  goals, a variable and a rule. Its README lists what foraging still needs that
  the language does not say: food as a quantity, sensing food or trails, and
  goals that repeat within a day.

## Minimal migration

1. Give places map points (`places.<id>.at`) and set a walking speed; walk-only
   routes such as `oak-market` can go, or stay as overrides.
2. Turn each `fire: once` rule with `move` into a goal on the actor (the three
   `*-commutes` rules in `examples/tram-street`). Ride and private routes
   (`oak-works`) stay as overrides; `move` stays for story beats.

## Build order

One PR per slice, tests beside the code.

1. **Derived walking**: place points, `walk_speed`. Tests: derived equals
   hand-written; old worlds byte-identical. *Done when* tram-street runs
   without its walk-only routes, same arrivals.
2. **Contract and goals**: `actors`, `goal_seeker`, habit, notices, time
   model, `go`; agents via `--acts`. Tests: same situation, same act;
   ungranted senses refused; met, late, missed across midnight. *Done when*
   tram-street's commuters run from goals.
3. **Rule of thumb and route planner**: authored `takes` refined by habit
   first; an installable planner with snapshots, latency, ride legs, query
   input, recorded lookups. Tests: no answer reads state newer than `now - latency`; same
   query and snapshot, same answer. *Done when* on a closure day the planner
   user leaves earlier and the habit user arrives late.
4. **Delays and waypoints.** Tests: a missed tram makes a goal late; a held
   walker replans; waypoints in order. *Done when* a replay shows a reroute.
5. **Cohorts and ledger detail**: params, anchors, spreads, member ids,
   streams, `trip_detail`. Tests: prefix stability; `world` byte-identical
   under both settings; no Stele gaps. *Done when* 5,000 members run in the
   browser well under the cap.
6. **Live agents, modules, promotion.** Tests: a scripted MCP client meets a
   goal and replays pinned; a silent agent's goal ends missed; a promoted
   member's history matches an `everyone` run. *Done when* a Daimon player
   meets a goal in a composed run.

## Open questions

Resolved by the owner (2026-12-05): a silent agent has no fallback; lookups
that lead to a decision are ledgered and cited; `trip_detail: crowd` by
default, `everyone` per run; mode choice weighs declared mode preferences
(and later weather), not travel time only; waypoints may be soft as well as
required (see "On the way").

1. **Fixtures.** Which two fixtures from different genres admit these keys?
2. **Stele.** Should Stele learn a "withheld" stream status from the manifest,
   beyond simply not seeing the stream?
