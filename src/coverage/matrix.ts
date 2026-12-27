export const systemViewTopLevelKeys = [
  "simfile_version",
  "name",
  "spawnfile",
  "clock",
  "variables",
  "generators",
  "dynamics",
  "rules",
  "ledger",
  "telemetry",
  "markers",
  "probes"
] as const;

export const coveragePrimitives = [
  "clock",
  "variables",
  "generators",
  "rules",
  "ledger",
  "telemetry",
  "markers/probes"
] as const;

export type TopLevelKey = typeof systemViewTopLevelKeys[number];
export type CoveragePrimitive = typeof coveragePrimitives[number];

export type CoverageStatus = "implemented" | "deferred";

// Authoring forms are ways of writing existing primitives that lower to them before a run.
export type CoverageSubject =
  | { kind: "top-level"; key: TopLevelKey }
  | { kind: "primitive"; primitive: CoveragePrimitive }
  | { kind: "authoring"; form: "map" | "derived-walking" | "goals" | "route-planner" | "trips" | "cohorts" | "access" | "migrate" | "movement-profiles" | "linked-groups" };

export interface CoverageRow {
  subject: CoverageSubject;
  claim: string;
  specRef: string;
  status: CoverageStatus;
  evidence: string;
}

export const matrix: CoverageRow[] = [
  {
    subject: { kind: "top-level", key: "simfile_version" },
    claim: 'Top-level `simfile_version` is structurally validated as `"0.2"`, or `"0.1"`, which is lowered to 0.2 as it is read.',
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/model.ts"
  },
  {
    subject: { kind: "top-level", key: "name" },
    claim: "Top-level `name` is structurally validated as a Simfile identifier.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "spawnfile" },
    claim: "Top-level `spawnfile` is parsed as an optional source pointer.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/model.ts"
  },
  {
    subject: { kind: "top-level", key: "clock" },
    claim: "Top-level `clock` is structurally parsed and required.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "variables" },
    claim: "Top-level `variables` is structurally parsed as an id-keyed map.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "generators" },
    claim: "Top-level `generators` is structurally parsed as an id-keyed map.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "dynamics" },
    claim: "Composed providers update owned state and emit declared events for rules and correlated probes.",
    specRef: "docs/DESIGN.md#composed-dynamics",
    status: "implemented", evidence: "src/run/composed-world.test.ts"
  },
  {
    subject: { kind: "top-level", key: "rules" },
    claim: "Top-level `rules` is structurally parsed as an id-keyed map.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "ledger" },
    claim: "Top-level `ledger` storage configuration is structurally parsed.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/schema/parse.test.ts"
  },
  {
    subject: { kind: "top-level", key: "telemetry" },
    claim: "Top-level `telemetry` snapshot configuration is structurally parsed.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/runtime/run-record.test.ts"
  },
  {
    subject: { kind: "top-level", key: "markers" },
    claim: "Top-level `markers` is parsed and evaluated against trace events.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/ledger/markers.test.ts"
  },
  {
    subject: { kind: "top-level", key: "probes" },
    claim: "Top-level `probes` is parsed and evaluated against trace artifacts.",
    specRef: "docs/SYSTEMS_VIEW.md#every-top-level-key",
    status: "implemented",
    evidence: "src/report/probes.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "clock" },
    claim: "Clock duration, simulated time, phases, and tick resolution execute deterministically.",
    specRef: "docs/DESIGN.md#clock",
    status: "implemented",
    evidence: "src/runtime/trace.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "variables" },
    claim: "Driven and derived numeric variables execute with range clamping.",
    specRef: "docs/DESIGN.md#variables",
    status: "implemented",
    evidence: "src/runtime/trace.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "variables" },
    claim: "Measured and instrument-fed variables execute at tick boundaries.",
    specRef: "docs/DESIGN.md#variables",
    status: "deferred",
    evidence: "src/runtime/trace-compile.ts"
  },
  {
    subject: { kind: "primitive", primitive: "generators" },
    claim: "Deterministic and seeded stochastic generators execute reproducibly.",
    specRef: "docs/DESIGN.md#generators",
    status: "implemented",
    evidence: "src/runtime/trace.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "rules" },
    claim: "Conditions, crossing modes, variable effects, speech, DM, and wake actions execute.",
    specRef: "docs/DESIGN.md#rules",
    status: "implemented",
    evidence: "src/runtime/trace.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "ledger" },
    claim: "Canonical event envelopes and byte-identical JSONL exports are implemented.",
    specRef: "docs/DESIGN.md#events-and-ledger",
    status: "implemented",
    evidence: "src/runtime/run-record.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "ledger" },
    claim: "SQLite and PostgreSQL ledger persistence are available as runtime backends.",
    specRef: "docs/SYSTEMS_VIEW.md#ledger",
    status: "deferred",
    evidence: "src/runtime/run-record.ts"
  },
  {
    subject: { kind: "primitive", primitive: "telemetry" },
    claim: "Snapshot cadence produces a deterministic telemetry artifact.",
    specRef: "docs/SYSTEMS_VIEW.md#telemetry--markers",
    status: "implemented",
    evidence: "src/runtime/run-record.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "markers/probes" },
    claim: "Containment and propagation marker scanning and verdicts are implemented.",
    specRef: "docs/SYSTEMS_VIEW.md#telemetry--markers",
    status: "implemented",
    evidence: "src/ledger/markers.test.ts"
  },
  {
    subject: { kind: "primitive", primitive: "markers/probes" },
    claim: "Probe expectations and bounded `after` plus `within` evaluation are implemented.",
    specRef: "docs/DESIGN.md#probes",
    status: "implemented",
    evidence: "src/report/probes.test.ts"
  },
  {
    subject: { kind: "authoring", form: "map" },
    claim: "An inline map or a GeoJSON map file lowers to the same navigation network whatever the order of its points, ways and features.",
    specRef: "docs/DESIGN.md#authoring-surface",
    status: "implemented",
    evidence: "src/schema/map-determinism.test.ts"
  },
  {
    subject: { kind: "authoring", form: "map" },
    claim: "A world rewritten with a map keeps the topology and every event of its hand-written navigation form; only positions along derived courses move.",
    specRef: "docs/DESIGN.md#authoring-surface",
    status: "implemented",
    evidence: "src/schema/map-lower.test.ts"
  },
  {
    subject: { kind: "authoring", form: "map" },
    claim: "The browser runtime, given the map file text in `files`, reproduces `simfile run --local` event for event and sample for sample.",
    specRef: "docs/DESIGN.md#authoring-surface",
    status: "implemented",
    evidence: "src/browser/browserMap.test.ts"
  },
  {
    subject: { kind: "authoring", form: "derived-walking" },
    claim: "A walk derived from place points and a walking speed takes the way and travel time of the hand-written route it replaces and runs byte for byte like it; a declared route for the pair still wins.",
    specRef: "docs/GOALS_AND_TRIPS.md#derived-routing-and-travel-time",
    status: "implemented",
    evidence: "src/runtime/derived-walk.test.ts"
  },
  {
    subject: { kind: "authoring", form: "derived-walking" },
    claim: "Worlds that declare no walking speed run byte-identical to the engine before derived walking.",
    specRef: "docs/GOALS_AND_TRIPS.md#derived-routing-and-travel-time",
    status: "implemented",
    evidence: "src/runtime/derived-walk.test.ts"
  },
  {
    subject: { kind: "authoring", form: "derived-walking" },
    claim: "`fixtures/maps/small-town-walks` (small-town before goals) and `fixtures/maps/tram-street` drop their walk-only routes and keep every event and sample but the route name.",
    specRef: "docs/GOALS_AND_TRIPS.md#build-order",
    status: "implemented",
    evidence: "src/browser/smallTownExample.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "The goal_seeker gives the same act for the same sensed situation, weighs declared mode preferences, learns habit, and draws a stochastic margin per goal and day.",
    specRef: "docs/GOALS_AND_TRIPS.md#deciding-when-to-leave",
    status: "implemented",
    evidence: "src/runtime/goal-seeker.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "Goals on the one world clock open per kept day, cross midnight, and end met, late or missed; a silent agent's goal ends missed with no fallback.",
    specRef: "docs/GOALS_AND_TRIPS.md#goals-and-time",
    status: "implemented",
    evidence: "src/runtime/goal-engine.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "Deterministic, stochastic and agent actors read the same granted senses and the same notices; ungranted senses and unauthorized go acts are refused; ledgers repeat whatever order actors are written in.",
    specRef: "docs/GOALS_AND_TRIPS.md#the-behavior-contract",
    status: "implemented",
    evidence: "src/runtime/goal-engine.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "An agent's go acts from `simfile run --acts` move it and land in the sealed ledger as agentic world.act events.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-2",
    status: "implemented",
    evidence: "src/run/run-driver.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "A go travels exactly the way it names (a route id, or `walk` for the derived walk) and its habit learns under it; strict input, and a go that cannot start is refused at its tick and asked about again.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-2",
    status: "implemented",
    evidence: "src/runtime/goal-acts.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "Unknown or all-zero mode preferences, upside-down margins and a route called `walk` are refused; agents without `affordance:go` and goals with no way there warn.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-2",
    status: "implemented",
    evidence: "src/schema/goals-semantic.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "`examples/small-town` runs its commuters (a cohort and two named people) from goals, not commute rules, identically in the browser and the native run.",
    specRef: "docs/GOALS_AND_TRIPS.md#build-order",
    status: "implemented",
    evidence: "src/browser/smallTownExample.test.ts"
  },
  {
    subject: { kind: "authoring", form: "goals" },
    claim: "With no planner installed, `fixtures/maps/rule-of-thumb` neighbours leave by their own rule of thumb (`takes`, its error drawn once per actor and goal): an overestimate arrives early, an underestimate late until habit corrects it; an uninstalled planner cannot be read.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-3",
    status: "implemented",
    evidence: "src/runtime/rule-of-thumb.test.ts"
  },
  {
    subject: { kind: "authoring", form: "route-planner" },
    claim: "On `fixtures/maps/closure-day` the planner user leaves earlier and meets its goal while the habit user arrives late; the departure cites the recorded `instrument.answered`, which cites its snapshot.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-3",
    status: "implemented",
    evidence: "src/runtime/route-planner.test.ts"
  },
  {
    subject: { kind: "authoring", form: "route-planner" },
    claim: "No answer reads closures newer than now minus the planner's latency; the same query against the same snapshot gets the same answer, noise included; unrecorded agent lookups never shift a mechanical actor's answers.",
    specRef: "docs/GOALS_AND_TRIPS.md#the-route-planner-as-an-instrument",
    status: "implemented",
    evidence: "src/runtime/route-planner.test.ts"
  },
  {
    subject: { kind: "authoring", form: "route-planner" },
    claim: "Ride legs come from the declared timetable (access, wait, ride, exit) and match the boarding and arrival of a rider who follows them; journeys change at places; an agent cites a lookup with its query, recomputed from its snapshot and bound to its asker and go; expired lookups move without their cause.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-3",
    status: "implemented",
    evidence: "src/runtime/route-planner.test.ts"
  },
  {
    subject: { kind: "authoring", form: "route-planner" },
    claim: "Unknown, ungranted or misplaced planners and malformed instruments are refused.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-3",
    status: "implemented",
    evidence: "src/schema/goals-semantic.test.ts"
  },
  {
    subject: { kind: "authoring", form: "route-planner" },
    claim: "`fixtures/maps/rule-of-thumb` and `fixtures/maps/closure-day` run identically in the browser and the native run, planner snapshots and recorded lookups included.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-3",
    status: "implemented",
    evidence: "src/browser/goalFixtures.test.ts"
  },
  { subject: { kind: "authoring", form: "route-planner" }, claim: "2,000 planner-wired cohort members with continuous walking speeds and 30-minute refreshes run a full day in `simfile/browser` within median-relative budgets, with byte-identical ledgers across closures and delays.", specRef: "docs/GOALS_AND_TRIPS.md#the-route-planner-as-an-instrument", status: "implemented", evidence: "src/browser/routePlannerBenchmark.test.ts" },
  {
    subject: { kind: "authoring", form: "trips" },
    claim: "A rider who misses its vehicle by a tick waits for the next and its goal ends late; a full vehicle holds a rider, who senses `full`, until one with room comes.",
    specRef: "docs/GOALS_AND_TRIPS.md#on-the-way-delays-and-replanning",
    status: "implemented",
    evidence: "src/runtime/replan.test.ts"
  },
  {
    subject: { kind: "authoring", form: "trips" },
    claim: "Deterministic, stochastic and agent walkers held at a closure are told on the same tick and replan alike by going again from where they stand; a full vehicle sends a goal_seeker on foot; `fixtures/maps/reroute` replays the turn in its viewer samples.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-4",
    status: "implemented",
    evidence: "src/runtime/replan.test.ts"
  },
  {
    subject: { kind: "authoring", form: "trips" },
    claim: "Required waypoints are walked in order and noticed as passed; a soft waypoint is skipped when its detour exceeds its limit and taken otherwise, by the world and by a planner alike.",
    specRef: "docs/GOALS_AND_TRIPS.md#on-the-way-delays-and-replanning",
    status: "implemented",
    evidence: "src/runtime/derived-walk.test.ts"
  },
  {
    subject: { kind: "authoring", form: "trips" },
    claim: "Replanning is opted into (`replan: true` on the policy or the go): without it nobody turns and an agent's go mid-way is refused as before; a reroute cites the closure that held it and teaches no habit.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-4",
    status: "implemented",
    evidence: "src/runtime/replan.test.ts"
  },
  {
    subject: { kind: "authoring", form: "trips" },
    claim: "`fixtures/maps/reroute` runs identically in the browser and the native run, reroutes included.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-4",
    status: "implemented",
    evidence: "src/browser/goalFixtures.test.ts"
  },
  {
    subject: { kind: "authoring", form: "cohorts" },
    claim: "Cohort members are drawn from their index alone (prefix stability), unknown policy parameters are refused, and `examples/small-town`'s cohort runs the same in any record order and in the browser as the CLI records it.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-5",
    status: "implemented",
    evidence: "src/runtime/cohorts.test.ts"
  },
  {
    subject: { kind: "authoring", form: "cohorts" },
    claim: "`world` is byte-identical under `trip_detail: crowd` and `everyone`, written streams have no seq gap, rules and probes give the same verdicts, and a withheld stream is declared with a digest its recompute must match.",
    specRef: "docs/GOALS_AND_TRIPS.md#ledger-detail",
    status: "implemented",
    evidence: "src/runtime/run-streams.test.ts"
  },
  {
    subject: { kind: "authoring", form: "cohorts" },
    claim: "5,000 members live a full day in `simfile/browser` within a per-tick and memory budget, from a Simfile under 8 kB.",
    specRef: "docs/GOALS_AND_TRIPS.md#built-slice-5",
    status: "implemented",
    evidence: "src/browser/cohortBenchmark.test.ts"
  },
  { subject: { kind: "authoring", form: "cohorts" }, claim: "Observer-driven crowd detail runs cohort members at full physical spacing and platform contact near named actors and rule, probe, marker or sense-watched places, while distant crowds skip spacing work deterministically from the seed.", specRef: "docs/GOALS_AND_TRIPS.md#observer-driven-crowd-detail", status: "implemented", evidence: "src/runtime/crowd-detail.test.ts" },
  { subject: { kind: "authoring", form: "cohorts" }, claim: "5,000 members with `foot_spacing` run a full day in `simfile/browser` within a median-relative per-tick budget using observer-driven crowd detail.", specRef: "docs/GOALS_AND_TRIPS.md#observer-driven-crowd-detail", status: "implemented", evidence: "src/browser/crowdDetailBenchmark.test.ts" },
  { subject: { kind: "authoring", form: "access" }, claim: "Every sense and affordance is held in one place, on an actor or a cohort or in a named `access` set it adds to; the goal engine and the world server both read it there, and `world.grants` and holder `grants` are refused in 0.2.", specRef: "CHANGELOG.md#one-permission-place", status: "implemented", evidence: "src/schema/access.test.ts" },
  { subject: { kind: "authoring", form: "access" }, claim: "`examples/ants` forages with a cohort, goals, places and a map alone, and runs the same in the browser as natively.", specRef: "CHANGELOG.md#simfile-02", status: "implemented", evidence: "src/browser/antsExample.test.ts" },
  { subject: { kind: "authoring", form: "migrate" }, claim: "Every 0.1 fixture reads with exactly the grants it wrote, migrates to 0.2 that reads back the same and migrates once, and trace worlds run to the same events, samples and bytes after `simfile migrate`.", specRef: "CHANGELOG.md#how-01-reads-as-02", status: "implemented", evidence: "src/schema/version.test.ts" },
  { subject: { kind: "authoring", form: "movement-profiles" }, claim: "World-declared `movement_profiles` (speed, size, link classes, `rest_classes`, `yield_priority`, optional `altitude` band), `access` class grants, profile-aware `route_planner` routing, cyclic `navigation.openings` waits, cross-profile shared-node yielding, and per-profile/per-corridor flow sampling run deterministically while leaving legacy 0.2 worlds byte-identical.", specRef: "specs/MOVEMENT_PROFILES.md", status: "implemented", evidence: "src/runtime/movement-profiles.test.ts" },
  { subject: { kind: "authoring", form: "movement-profiles" }, claim: "5,000 movers mixed across three movement profiles with cyclic timed openings and linked groups run a full day in `simfile/browser` within median-relative per-tick and heap budgets.", specRef: "specs/MOVEMENT_PROFILES.md", status: "implemented", evidence: "src/browser/movementProfilesBenchmark.test.ts" },
  { subject: { kind: "authoring", form: "movement-profiles" }, claim: "`examples/apron` demonstrates three movement profiles, cyclic timed openings, linked groups, and flow sampling identically in `simfile/browser` and native runs.", specRef: "specs/MOVEMENT_PROFILES.md", status: "implemented", evidence: "src/browser/apronExample.test.ts" },
  { subject: { kind: "authoring", form: "linked-groups" }, claim: "Linked groups (`groups` and cohort `group_size`) depart and route together, enforce `cohesion` distance, split/rejoin under `never`/`on_wait`/`on_capacity` and agentic `go` acts, and count the full party against service vehicle capacity.", specRef: "specs/MOVEMENT_PROFILES.md#6-linked-groups-groups-and-cohort-group_size", status: "implemented", evidence: "src/runtime/linked-groups.test.ts" }
];
