# Movement Profiles, Timed Openings, and Linked Groups

This specification defines generic multi-profile movement, network and area
classes, cyclic timed openings, cross-profile node yielding, flow sampling,
and linked groups in Simfile 0.2.

Simfile stays genre-neutral. The schema never names cars, planes, trams,
ships, or pedestrians. Each world declares its own movement profiles, network
classes, area classes, and schedules as authored data.

## 1. Movement Profiles (`movement_profiles`)

Top-level `movement_profiles` is a map keyed by profile id. Each profile
declares physical movement capabilities and rules:

```yaml
movement_profiles:
  walker:
    speed: 1.4
    size: [0.65, 0.65, 1.7]
    classes: [walkway, apron]
    rest_classes: [terminal, apron]
    yield_priority: 10
  tug:
    speed: 6.5
    size: [4.2, 2.0, 2.2]
    classes: [service_lane, apron]
    rest_classes: [bay, apron]
    yield_priority: 5
  craft:
    speed: 25
    size: [18, 16, 6]
    classes: [taxiway, corridor]
    rest_classes: [stand]
    yield_priority: 20
    altitude: [0, 300]
```

Fields on each profile:

- `speed`: positive finite number in metres per second (`(0, 1000]`). Default
  travel speed for movers using this profile.
- `size`: optional `[length, width, height]` in positive metres. Defaults to
  `[foot_spacing, foot_spacing, 1.7]` when `navigation.foot_spacing` is set,
  otherwise `[0.65, 0.65, 1.7]`.
- `classes`: optional non-empty unique list of network class identifiers this
  profile may traverse.
- `rest_classes`: optional non-empty unique list of place/area class
  identifiers where this profile may stop, park, or rest.
- `yield_priority`: optional finite number, default `0`. Higher values hold
  right-of-way over lower values at shared nodes and crossings.
- `altitude`: optional `[min, max]` elevation band in metres (`min <= max`).
  When set, the mover may only traverse links whose endpoint elevations `y`
  both satisfy `min <= y <= max`.
- `switch_to`: optional non-empty unique list of other declared profile ids
  that a mover in this profile may switch into at a compatible resting place.
- `flow_groups`: optional boolean. Cohort members on this profile travel as
  counted flow groups over its classed links (needs `navigation.flow_groups`
  and `classes`).
- `class_costs`: optional map of link class to a factor in `[0.1, 100]`.
  Flow groups on this profile choose the ride whose length, weighed by these
  factors, is least: a metre of a link carrying a listed class costs that
  many metres (the lowest listed class of the link wins, unlisted links cost
  `1`). Travel time follows the real length. Needs `flow_groups: true`.

Assigning profiles and speeds:

- `actors.<id>.profile`, `cohorts.<id>.profile`, `bodies.<id>.profile`, and
  `access.<id>.profile` reference a declared profile id. A holder's inline
  `profile` overrides its `access` set's `profile`.
- `actors.<id>.speed` (positive finite, `(0, 1000]`) and
  `cohorts.<id>.params.speed` (fixed or drawn distribution, clamped to
  `(0, 1000]`) override the profile's default `speed` per actor or member.
- Legacy `movement.walk_speed`, `actors.<id>.walk_speed`, and
  `cohorts.<id>.params.walk_speed` remain valid and unchanged.

## 2. Network and Area Classes (One Permission Place)

Permissions stay in one place: `access` sets and inline holder fields on
actors and cohorts.

- **Network links**: `navigation.links` options accept `classes: string[]`.
  In `map.ways` and GeoJSON `LineString` features, `classes` lowers directly
  onto `navigation.links` options.
- **Places / areas**: `places.<id>` accepts `classes: string[]` and optional
  `rest_capacity: Record<profileId, positiveInteger>` bounding how many movers
  (or parked profiles) of each profile may rest at that place concurrently.
- **Holder permissions**: `access.<id>`, `actors.<id>`, and `cohorts.<id>`
  accept optional `classes: string[]` (and `profile: string`) alongside
  `senses` and `affordances`.

Effective rules:

- A mover's permitted network classes are the union of its profile's `classes`
  and its holder's `access` + inline `classes`.
- An untagged link (no `classes`) is traversable by any mover whose `altitude`
  band covers both endpoints.
- A tagged link (`classes` non-empty) is traversable only by movers holding at
  least one class listed on the link (and whose `altitude` covers both
  endpoints).
- If a mover's profile declares `rest_classes`, the mover may only rest, stop,
  or end a trip at places whose `classes` contain at least one class in
  `rest_classes`.
- `route_planner` filters open graphs by each asker's effective `classes`,
  `altitude`, `rest_classes`, and movement speed. Deterministic, stochastic,
  and agent actors receive the same profile-aware answers.

## 3. Timed Openings (`navigation.openings`)

`navigation.openings` declares compact cyclic schedules (such as signals,
lock gates, or slot openings) on a section or a node:

```yaml
navigation:
  openings:
    - section: north-gate
      cycle_ticks: 10
      open_ticks: 4
      offset_ticks: 0
      classes: [service_lane]
    - node: crossing-1
      cycle_ticks: 10
      open_ticks: 5
      offset_ticks: 5
```

Fields:

- `section` or `node` (point name in `map`, lowered to node index in
  `navigation`): exactly one is required.
- `cycle_ticks`: integer `>= 2`.
- `open_ticks`: integer `>= 1` and `< cycle_ticks`.
- `offset_ticks`: optional integer `>= 0`, default `0`.
- `classes`: optional non-empty unique list of classes governed by the opening.
  When omitted, all movers crossing that section or node are governed. When
  present, only movers holding at least one listed class are governed (even on
  shared links carrying multiple link classes).

Semantics:

- At tick `t`, `phase = ((t - offset_ticks) % cycle_ticks + cycle_ticks) % cycle_ticks`.
  The opening is open when `phase < open_ticks` and closed otherwise.
- Unlike `navigation.changes` (unplanned closures that trigger detours), a
  closed timed opening holds approaching movers at the gate before entry until
  it opens. Movers wait instead of rerouting, even with `replan: true`.
- A mover already inside the gated link or node finishes clearing it.
- Held movers report `navigation: "waiting"` (and `sense:here` exposes
  `hold: "waiting"`).
- `route_planner` treats timed openings as passable (never closed) and adds
  expected cyclic wait (`(cycle_ticks - open_ticks)^2 / (2 * cycle_ticks)`
  rounded to whole ticks on the leg) when comparing routes.

## 4. Spacing, Queuing, and Yielding Across Profiles

When `movement_profiles` is declared, every profile participates in physical
spacing, queuing, and deterministic right-of-way:

- **Vertical separation**: movers whose vertical center distance satisfies
  `|y1 - y2| >= (h1 + h2) / 2` never conflict.
- **Same-profile and multi-profile link spacing**:
  - Foot-scale profiles (`diameter <= 2.5 * foot_spacing`) use `FootTraffic`
    2D spacing with their profile footprint and `yield_priority`.
  - All other profiles (including large profiles and networks without
    `foot_spacing`) enforce longitudinal following distance along each directed
    link based on mover length (`(len1 + len2) / 2 + 0.5` m) and link `lanes`,
    queuing cleanly behind stopped or slower movers (`navigation: "crowded"`).
- **Shared-node right-of-way**: all active movers (`FootJourney` movers and
  `ClearanceWorld` bodies) share a deterministic node right-of-way pass each
  tick:
  - Each active mover claims the node it occupies (if within clearance) and the
    next node it will enter during the tick, tagged with its profile,
    `yield_priority`, elevation `y`, and height.
  - Movers already occupying the node keep right-of-way to exit.
  - Among approaching movers (both cross-profile and same-profile for
    non-`FootTraffic` profiles), higher `yield_priority` proceeds and lower
    `yield_priority` holds short of the node.
  - Equal priority resolves deterministically by departure tick, profile id,
    then actor id.
- Crossing `ClearanceWorld` bodies with different profiles also resolve
  right-of-way by `yield_priority`.

## 4b. Conflict discs (`navigation.conflicts`)

Optional discs on a node. Every profile uses them. A mover whose distance to
the node is at most `radius` is inside and is not held. Any other mover within
`approach` metres (default `4 * radius`) whose course still enters the disc
waits at its current step; a mover leaving it, or passing by, neither waits
nor holds anyone. When nobody is inside, the highest `yield_priority` proceeds
and the others wait. Movers of equal `yield_priority` never hold each other: a
disc orders only movers of different priorities, so a crowd crosses together
and two trams on one line leave each other to clearance.
Deterministic, stochastic, and agent actors share the same hold.

```yaml
navigation:
  conflicts:
    - { node: crossing, radius: 3, approach: 14 }
    - { node: jog, radius: 6, approach: 16, alternate: 6 }
```

A disc with `alternate` (whole ticks) is a narrow passage that two ways take
in turns, the oscillating flow pedestrians show at a bottleneck. Every walker
counts, coarse crowd walkers included; vehicles never take turns in it. A
mover's way is the direction from where it stands to where its course leaves
the approach ring after the disc. The way that holds the turn walks in. The
other way waits at its current step. After `alternate` ticks, or as soon as
nobody more of its way is coming, the turn starts emptying: everyone outside
waits, and those inside finish. The turn passes to the waiting way once the
disc has emptied, or after another `alternate` ticks, so neither way starves.

Walkers keep right in two-way flow. A walker meets an opposing flow when
someone heading the other way is within eight walker widths. Such a walker that
stepped out to pass goes back to its own lane once that is free, except within
two walker widths of the ends of the stretch it walks, where walkers merge. When
blocked, it gets round someone coming the other way on its own side, never
through the oncoming lane. A crowd all going one way uses the full width. Any
walker blocked by someone waiting, at a light, a disc or a queue, queues behind
them on its own side.

## 4a. Place Resting Capacity and Mid-Trip Profile Switching

- **Place resting capacity (`places.<id>.rest_capacity`)**: a place may limit
  how many movers and parked profiles of a given profile can occupy it at once.
  - A mover arriving at a full place holds outside (`navigation: "full"`,
    `sense:here` `hold: "full"`) and enters in deterministic actor-id order
    when a slot frees up.
  - When choosing a transfer place or replanning (`replan: true`) on
    `hold: "full"`, movers seek another eligible place with open capacity, or
    wait if none is open.
- **Mid-trip profile switching (`switch_to`)**: a mover in profile `A` may
  switch to profile `B` at a place `P` when `A` may rest at `P` and either
  `A.switch_to` lists `B` (and `B` may rest at `P`) or the mover is reclaiming
  its own `B` previously parked at `P`.
  - Switching `A -> B` parks `A` at `P` (retaining one `rest_capacity[A]` slot
    at `P` until reclaimed) and emits `profile.switched`.
  - Reclaiming a parked `B` at `P` switches back to `B`, frees the parked slot
    when departing `P`, and emits `profile.switched`.
  - Both `route_planner` and direct derived-network routing plan multi-leg
    profile-switching journeys (`origin --(A)--> P --(B)--> destination`),
    skipping full transfer places. Agentic actors can also switch explicitly
    via `affordance:go` with `mode: <targetProfile>`.

## 5. Per-Profile and Per-Corridor Flow Sampling

When `movement_profiles` is declared:

- Each tick sample includes `flows: { byProfile, byCorridor }` counting all
  active movers (named actors, cohort members, and bodies) by movement profile
  and by corridor (`section` name when present, else `"<fromNode>><toNode>"`,
  else route or service id).
- When cohorts are also present, `sample.crowd` includes `byCohort`,
  `byProfile`, and `byCorridor` across all active cohort movers, including
  coarse or unobserved trips.
- Zero counts are omitted and keys are sorted lexicographically.

## 6. Linked Groups (`groups` and Cohort `group_size`)

Named linked groups are declared at top-level `groups`:

```yaml
groups:
  crew_a:
    members: [ada, ben, cy]
    leader: ada
    cohesion: 4
    split: on_wait
    rejoin: at_destination
```

Cohort linked groups are declared on `cohorts.<id>`:

```yaml
cohorts:
  visitors:
    count: 30
    group_size: { uniform: [2, 4] }
    cohesion: 5
    split: on_capacity
    rejoin: at_destination
```

Fields:

- `members` (top-level `groups`): unique list of `>= 2` named actors. An actor
  belongs to at most one group.
- `leader`: optional actor id in `members`, default `members[0]`.
- `group_size` (cohorts): integer `>= 2` or `{ uniform: [min, max] }` with
  integers `>= 2`. Partitions members `0..count-1` deterministically from the
  cohort seed into groups `<cohort>#0`, `<cohort>#1`, ... sharing the leader's
  anchors and daily goals.
- `cohesion`: optional positive finite metres (default `5`). Maximum spatial
  spread while linked members walk together.
- `split`: optional `"never" | "on_capacity" | "on_wait"` (default `"never"`).
- `rejoin`: optional `"at_destination" | "next_node" | "manual"` (default
  `"at_destination"`).

Mechanics:

- **Shared departure and route**: when a linked group's leader departs (via
  policy, rule, or agentic `affordance:go`), all currently linked co-located
  members depart together on the same route or derived way at the slowest
  member's pace. If a companion lacks a valid route or rest permission to the
  destination, that companion splits out (`group.split`, `reason: "no_route"`)
  while eligible members depart. Linked mechanical followers defer departure
  to their leader while co-located.
- **Agentic control**: `affordance:go` accepts optional
  `group: "together" | "split" | "rejoin"`. A linked member passing
  `group: "split"` detaches and moves solo (`group.split`); passing
  `group: "rejoin"` (or arriving at the leader's place under
  `rejoin: "at_destination"`) rejoins (`group.rejoined`).
- **Cohesion**: while linked members move together on the network, if spatial
  spread exceeds `cohesion`:
  - Under `split: "never"` or `"on_capacity"`, leading members pace/hold until
    lagging members close within `cohesion`.
  - Under `split: "on_wait"`, lagging members detach (`group.split`) and
    continue independently, rejoining at the next common node
    (`rejoin: "next_node"`) or destination (`rejoin: "at_destination"`)
    (`group.rejoined`).
- **Capacity counts the party**: at scheduled service stops with `capacity`,
  every member of a party occupies one seat.
  - Under `split: "never"` or `"on_capacity"`, ready members wait for linked
    companions still walking access before boarding. Under `split: "on_wait"`,
    ready members may board an available vehicle, splitting off lagging
    companions still in access (`group.split`, `reason: "wait"`).
  - Under `split: "never"` or `"on_wait"`, a waiting party boards only when
    remaining vehicle capacity is at least the boarding party size; otherwise
    the party waits (`full: true`).
  - Under `split: "on_capacity"`, once the party is ready, as many members as
    fit board; the remainder detaches (`group.split`, `reason: "capacity"`),
    waits for a later vehicle, and rejoins on arrival (`group.rejoined`).
- **Events**: `group.split` and `group.rejoined` are canonical event kinds
  usable in rules and probes. Group trips tag `group: <groupId>` on
  `presence.left` and `presence.arrived`.

## 7. Version and Migration Rules

- All keys above are additive to Simfile `"0.2"` and are refused in `"0.1"`
  files (directing authors to `simfile migrate`).
- Existing `"0.2"` (and lowered `"0.1"`) worlds that omit `movement_profiles`,
  `groups`, link/place `classes`, and `navigation.openings` use the implicit
  walking profile (`movement.walk_speed`, `navigation.foot_spacing`), omit
  `sample.flows` and extended `sample.crowd` breakdown keys, and produce
  byte-identical ledgers and samples.
- No existing `"0.2"` world requires migration.
