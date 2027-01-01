# Changelog

## 0.3

Trace worlds may declare `external_inputs`. Each source binds a quota variable, an
exclusive accepted counter and a fixed destination variable named `to`.
Supply `rows` as a finite unit count or ordered records with unique `id` and
string `payload`. The quota's single unconditional set_eq admits one row per
unit before later generators run. Exhaustion emits nothing. Each admission
records a digested external `world.input` before incrementing both counters.
The cap is 1,000 per tick and 100,000 per run. Pass the ordered event payloads
as `inputTape` to verify a trace or browser replay. The engine reads no feeds.
Older worlds keep their semantics. Migration changes just the version of 0.2
files and also lowers 0.1 permissions as described below.


This file records changes to the Simfile language, the `simfile_version` a
file declares. Package releases follow their own numbers.

## Simfile 0.2

### Boarding and leaving a line

- Agent actors may hold two more body affordances beside `affordance:go`.
  `affordance:board` with `{ line, stop? }` boards a chosen service line at a
  stop that serves the place the actor stands at (a declared ride route boards
  or alights there). The ride is open: the rider stays aboard past every stop
  until it leaves. A body of that line standing at the stop with no free seat
  refuses it (`full`); with none there yet the rider waits for one with a seat.
- `affordance:leave` with `{ to? }` gets a rider off at the stop its body
  stands at, open ride or planned one, and it walks to the place that stop
  serves (`to` picks one when several share it). It is refused while the body
  is moving (`not_stopped`) or the actor rides nothing (`not_aboard`).
- A board or leave act queued for a tick holds the doors of the body it names
  for that tick, so the body the agent saw standing waits for it. Simfile names
  no vehicle kinds and never picks who acts. New refusal codes: `unknown_line`,
  `unknown_stop`, `full`, `not_aboard`, `not_stopped`.

### Riding flow groups

- `movement_profiles.<id>.flow_groups: true` lets a goal-seeking cohort whose
  own profile is `<id>` travel as counted flow groups (it needs
  `navigation.flow_groups: true` and `classes`). Its groups ride only links
  whose classes the profile holds, at the profile's speed, by the shortest
  length; `class_costs` weighs that length by link class (a metre of a link
  with a listed class costs that many metres, the lowest listed class wins)
  so riders take a longer way to keep to the links they prefer, timed by its
  real length; they wait at every opening that applies to those classes. A ride
  ends at the goal when the profile may rest there, else at the rest place
  nearest the goal on foot, and the group walks on; its vehicles stay parked
  there until it walks back to them. When its vehicles cannot make a trip the
  group walks. Flow groups count parked vehicles but do not fill
  `rest_capacity`.
- Worlds with riding flow groups report each link's load under the profile on
  it, the riders who entered each link (`flows.byLink.<link>.entered`), the
  trips groups finished by main mode (`flows.trips`: walks to and from a
  service stop count with the ride as one trip by the service's mode) and the
  vehicles parked by place and profile (`crowd.parked`). Walk-only flow worlds
  keep their shape. A riding cohort may start at a place its profile cannot
  rest at: its vehicles stand at the rest place nearest it on foot.

### Conflict discs

- `navigation.conflicts` is an optional list of `{ node, radius, approach }`.
  A mover already inside the disc finishes. Other movers within `approach`
  metres wait. When the disc is empty, the higher `yield_priority` enters.
  `approach` defaults to four times `radius`. 0.1 files reject the key.
- A disc with `alternate: <ticks>` is a narrow passage. Its two ways take
  turns: one walks in while the other waits, then the passage empties and the
  turn passes, after at most twice `alternate` ticks.
- Walkers keep right where someone comes the other way, and queue behind
  waiting walkers on their own side. A crowd all going one way still uses the
  full width of the walkway.

0.2 names the language as it now is, and gives every permission one place.
Simfile still reads every 0.1 file: it lowers a 0.1 file to 0.2 as it reads
it, and an existing 0.1 trace world runs to the same bytes as before (dynamics
worlds seal the installed package's `simfile/dynamics` type surface into their
provider build receipt and closure digest).
`simfile migrate <file>` rewrites a 0.1 file as 0.2, and `--check` fails in CI
while a file still needs it.

### Place frontage

- `places.<id>.frontage` is optional. `window` names a colour, hours and how
  many staff stand in the street window. `terrace` names outdoor seats and
  the hours they are set out. `terraceShare` in the runtime is the share of
  visitors who sit outside: none when shut, a sliver in the rain, and a full
  house on a warm weekend evening. 0.1 files reject the key.

### One permission place

- Every sense and affordance anyone holds is written on an actor or a cohort.
  AI agents are actors too: `policy: agent`, with an `entity` when the world
  server seats them.
- `access` (top level) names permission sets: `{ senses, affordances }`.
  An actor or a cohort names one with `access: <name>`; `senses` and
  `affordances` written on it add to that set. Unknown keys and unknown set
  names are refused. Access sets replace YAML anchors for shared grants.
- `actors.<id>.entity` seats an actor in the world server. Its world-surface
  senses and affordances (every reference but the engine's own
  `sense:agenda`, `sense:here`, `sense:instrument/<id>` and `affordance:go`)
  are served there; an actor without an entity cannot hold one, and a cohort
  never does.
- An agent with a presence has a body the goal engine moves; an agent without
  one is a mind the world server seats, and holds no goals.
- Removed: `world.grants` (`world` is now only its `id`), and the `grants` key
  on actors and cohorts. The world server, MCP observe and act, run records,
  observe reports and the goal engine all read the actors.

```yaml
simfile_version: "0.2"
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
actors:
  analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }
  cy: { policy: commuter, access: commuter, goals: [{ at: works, by: "09:00" }] }
cohorts:
  residents: { count: 800, policy: commuter, access: commuter }
```

### Observer-driven crowd detail

- Under the default `navigation.foot_detail: adaptive`, cohort members run at
  full physical detail (bodily spacing, queues, platform placement, door
  clearance) only near in-world observers: named actors (actors with their own
  policy, mind or declared presence) and places or stops measured by a rule,
  generator, probe, marker or granted sense (`sense:<place>`). Elsewhere cohort
  members run coarse, keeping their trips, timings, vehicle capacity and counts
  while passing through each other and skipping spacing work.
- Added `navigation.detail_radius` (optional nonnegative metres, requires
  `foot_spacing`, default `30 * foot_spacing`): radius around each observer
  pose and watched place. Setting `navigation.foot_detail: full` forces full
  physical spacing for every cohort member everywhere.
- `simfile view` places visible crowd members on demand from the run seed and
  recorded crowd counts for drawing only, without touching the run state or
  ledger.

### Group flows and declared outings

- `navigation.flow_groups: true` moves cohort members who take no private
  vehicle as counts on the links: members holding the same places and leaving
  within ten minutes travel as one group, with full spacing only near in-world
  observers.
- `navigation.outings` (requires `flow_groups`) declares the world's daily
  rhythm beyond each cohort's own goals: a list of `{ id, share, at,
  spread_minutes, stay_minutes, from }`. Each sends `share` of every
  start-and-away pair of places out, arriving around wall-clock `at` give or
  take `spread_minutes`, staying `stay_minutes`, then back. `from` is `start`
  (default, the place members start the day at) or `away`. Without outings,
  nobody goes out beyond their own goals; the runtime keeps no rhythm of its
  own.
- `sample.crowd` counts each person once: people out on an outing stand at
  the outing's place or travel with it, not also with their own group, and a
  group that arrives this tick stands at its place without also counting as
  travelling.
- Nobody is out on two outings at once: an outing passes over members already
  out within an hour of its window, so overlapping outings may send fewer than
  their share.

```yaml
navigation:
  flow_groups: true
  outings:
    - { id: lunch, share: 0.22, at: "12:10", spread_minutes: 55, stay_minutes: 25, from: away }
    - { id: night-carts, share: 0.04, at: "02:30", spread_minutes: 60, stay_minutes: 40 }
```

### Movement profiles, timed openings, and linked groups

- Added top-level `movement_profiles` (`speed` up to 1000 m/s, optional `size`,
  network `classes`, `rest_classes`, `yield_priority`, and optional `altitude`
  band) referenced via `profile` on `access` sets, `actors`, `cohorts`, and
  `bodies`, plus per-actor `speed` and cohort `params.speed`.
- Added network class tagging (`classes`) on `navigation.links` (lowered from
  `map.ways` and GeoJSON `LineString` properties), `places.<id>.classes`, and
  holder `classes` inside `access` sets, `actors`, and `cohorts`.
- Added `navigation.openings` for compact cyclic timed openings on sections or
  nodes (`cycle_ticks`, `open_ticks`, `offset_ticks`, optional `classes`) where
  movers wait (`navigation: "waiting"`, `hold: "waiting"`) instead of rerouting.
- Added cross-profile right-of-way yielding at shared nodes across foot movers
  and clearance bodies, profile-aware `route_planner` routing, and per-profile
  and per-corridor flow sampling (`sample.flows` and `sample.crowd.{byCohort,
  byProfile, byCorridor}`).
- Added linked groups via top-level `groups` (`members`, `leader`, `cohesion`,
  `split`, `rejoin`) and cohort `group_size`, plus `group` (`together`,
  `split`, `rejoin`) on `affordance:go` and `group.split` / `group.rejoined`
  events. Vehicle capacity counts the full waiting party.
- See `specs/MOVEMENT_PROFILES.md`. Existing 0.2 worlds that omit these keys
  keep the default walking behavior and run byte-identically.

### Temporal fidelity and coarse time jumps

- Added top-level `fidelity` (`default: full | coarse`, `spans: [{ from, to,
  level }]` accepting `HH:MM` clock bounds or integer tick bounds, and
  `encounters: { window, place_rate, link_rate, cooldown, kinds }`). Omitting
  `fidelity` keeps `full` everywhere and preserves byte-identical runs on
  existing 0.1 and 0.2 worlds.
- Added runtime fidelity overrides via `simfile run --fidelity
  <from>..<to>=<level>` and `session.seek(targetTick, { fidelity, handoff,
  encounters })` on `SimfileTraceSession` and `BrowserWorldSession`.
- Added `fidelity.changed` (`{ from, to, tick, reason }`) on every fidelity
  transition, `fidelity` tagging on non-full `clock.sync` events and telemetry
  samples, `manifest.fidelity_schedule` and `streams.recompute.fidelity_schedule`
  for deterministic stream verification, and `fidelity_levels` on probe results.
- Added deterministic seeded co-presence encounter events `encounter.met`,
  `encounter.talked`, and `encounter.delayed` during `coarse` spans (usable in
  rules, probes, and markers without fabricating coordinates).
- See `specs/FIDELITY.md`.

### External data sidecars (`data`)

- Added top-level `data` mapping any subset of `places`, `navigation`,
  `routes`, `services`, and `bodies` to `{ path, sha256 }` sidecar files
  beside the Simfile (`.json`, `.yaml`, or `.yml`).
- Sidecar files are verified against their declared SHA-256 UTF-8 digest in
  both the CLI (`readSimfileFiles`) and `simfile/browser` (`options.files`),
  enforcing per-file (`16,777,216` code units) and total (`67,108,864` code
  units) caps separate from the 1 MiB main Simfile cap.
- See `specs/DATA_SIDECARS.md`. Existing 0.1 and 0.2 worlds without `data` run
  byte-identically.

### How 0.1 reads as 0.2

- An actor's or cohort's `grants: { senses, affordances }` becomes its own
  `senses` and `affordances`. Grants that two or more holders share through a
  YAML anchor become an `access` set named after the anchor.
- Each `world.grants.<id>` becomes the actor `<id>` with that `entity`, its
  senses and affordances added to the actor's own. A participant with no policy
  and no presence gets `policy: agent`.
- A 0.1 file may not use 0.2 keys; a 0.2 file may not use `grants`.
- A run record keeps the version its source declared.

### JavaScript API changes

- Removed: `parsed.simfile.world.grants` (`parsed.simfile.world` holds only
  `id`), `simfileWorldGrantSchema`, `SimfileActorGrants`, and
  `actorGrantsSchema`.
- Use `worldAccess(parsed.simfile)` (and `worldParticipants(parsed.simfile)`)
  for world-server participant grants, and `holderGrants()`, `engineGrants()`,
  and `simfileAccessSetSchema` for actor and cohort permissions.

### Keys added under 0.1, now part of 0.2

Each of these first shipped while files still said `"0.1"`:

- `map`: named points and ways, inline or as a GeoJSON file beside the
  Simfile, lowered to `navigation`; map places may carry a presentation `use`
  hint, and ways a `name`.
- `places.<id>.at`, `movement.walk_speed` and walks derived from the map
  without routes.
- `navigation` (nodes, links, sections, changes, foot spacing, single-file
  sections, `foot_detail`, `foot_interest`, `trip_detail`), `services` with
  stops, terminals, capacity and hours, `bodies`, and route `walk`, `ride`
  and `clearance` courses.
- `actors` with `walk_speed`, `policy` and `goals` (`at`, `by`, `early`,
  `late`, `give_up`, `not_before`, `days`, `stay`, `takes`, `through`).
- `policies` with the built-in `goal_seeker` (`estimate`, `planner`,
  `margin`, `learn`, `modes`, `replan`).
- `instruments` with the `route_planner` kind.
- `cohorts`: a count, a seed, a start anchor, bounded `params`, weighted
  anchors and goals with spreads; member ids `<cohort>.<index>`.
- `markov` generators, and `normal` and `exponential` draws with expression
  parameters.
- `meta`, `dynamics`, `world` and `world_sidecar`.
- Goal, instrument and travel events (`goal.met`, `goal.late`,
  `goal.missed`, `instrument.published`, `instrument.answered`,
  `presence.rerouted`, `service.boarded`, `service.alighted`,
  `navigation.closed`, `navigation.opened`) for rules and probes.

## Simfile 0.1

The kernel: `clock`, `places`, `presence`, `routes`, `variables`,
`generators`, `rules`, `markers`, `probes`, `ledger`, `telemetry` and the
`spawnfile` pointer.
