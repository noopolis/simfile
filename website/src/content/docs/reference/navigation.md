---
title: Movement and Navigation
description: Maps, routes, services, bodies, navigation networks and foot traffic in a Simfile.
---

These keys describe how actors and bodies move between places. They run the
same way in `simfile run --local` and in the [browser runtime](/reference/browser).

## Maps

A `map` names the points of a world and the ways between them: streets,
corridors, trails, tracks, anything walked or driven along. Walks,
stops, standing places and bodies then refer to points by name. Simfile turns
the map into the navigation network described further down this page, the
low-level form, before anything runs. Both forms run the same engine.

A map is written inline for a small world, or kept in its own GeoJSON file for
a large or generated one. Units are metres and headings are degrees.

### Positions

Both forms write a position the same way: `[x, z]` on the ground, or
`[x, z, elevation]` off it. `x` and `z` span the ground plan and the
elevation is the engine's `y`. A heading is never part of a position.

### Inline map

```yaml
map:
  points:
    oak: [25, 12]                        # [x, z], on the ground
    market: [60, 50]
    works: [114, 16, 3]                  # [x, z, elevation]
    depot: { at: [130, 16], heading: 90 } # a point with its own heading
  ways:
    - oak - market - works
    - market > depot
    - chain: works - depot
      name: Canal Bridge
      section: canal-bridge
      lanes: 1
      width: 1.2
```

`points` maps a point id to a position, or to a record `{at, heading?}` with
the position in `at` and a heading in degrees. Ids use the Simfile identifier
form. `ways` is a list. Each entry is a chain, or a record with the chain in
`chain` and any of `name`, `section`, `lanes` and `width`.

### Way chains

```text
chain := point (" - " point | " > " point)+
```

Tokens are separated by whitespace. `a - b` is two-way: it joins
`a` to `b` and `b` to `a`. `a > b` is one-way, from `a` to `b`. A chain joins
each neighbouring pair in turn, so `a - b > c` is two-way from `a` to `b` and
one-way from `b` to `c`. Operators need whitespace on both sides, because
ids can contain dashes: `oak-lane - market` joins two points, while
`oak-lane-market` is one id. A chain has no colon: YAML would read
`- a - b: c` as a record.

Ways that share a point meet there; that is how junctions are made. There
is no other way to connect two ways.

A way record's options apply to every link of its chain:

- `name` is the way's human name, any text, such as `Canal Bridge`. It
  labels the way in messages and changes nothing else.
- `section` puts the links in a section, so a closure such as
  `changes: [{tick: 40, section: canal-bridge, closed: true}]` closes the
  whole way, and `single_file: [canal-bridge]` narrows it. Several ways may
  share a section; they then close together.
- `lanes` (a whole number of at least 1) and `width` (metres) describe the
  walkway, as in [walkway lanes](#walkway-lanes).

### Map file

```yaml
map: ./street.geojson
```

`map` can instead name a GeoJSON file, relative to the Simfile. The reference
starts with `./`, ends in `.geojson` or `.json`, and does not leave the
Simfile's folder; the command line also refuses a link that leads out of it.
A world uses either an inline map or a map file, never both: `map` is one or
the other.

The file is a `FeatureCollection` in local planar metres. Its positions are
`[x, z]` or `[x, z, elevation]`, as in an inline map. A file that names a
coordinate system (`crs`), or whose positions all fit within one unit and look
like longitude and latitude, is refused: convert it to local metres first.

- A `Point` feature is a point. Its `id` property is the id the Simfile uses;
  it may carry `heading` (degrees) and a human `name`, and a presentation-only
  `use` hint (`home`, `library`, `cafe`, `works`, `market`, `park` or any text).
  The engine ignores `use`; a viewer may read it to draw a place's plan. A place
  takes the `use` of the point it stands at (its `at`), else of a point named
  like it (`oak` or `oak-1`); with no `use`, or one the viewer does not know, it
  draws a neutral plan. A place's name never decides how it is drawn.
- A `LineString` feature is a way through its coordinates. Its optional
  properties are `name`, `section`, `lanes`, `width`, `oneway`, `bridge` and
  `tunnel`. It is two-way unless `oneway` is `true`, `yes` or `1` (coordinate
  order only) or `-1` (against coordinate order).
- Tags may be text, as exported maps write them: `lanes: "2"`,
  `width: "1.5"`, `oneway: "no"`.
- A way vertex at the exact position of a point passes through that point.
  Any other vertex is an unnamed point. Unnamed points join ways like named
  ones but cannot be referred to from the Simfile.
- Exact positions are the only joins, so near-misses are refused: two
  positions within 3 cm of each other on the ground plan, or one directly
  above another, are an error. A way marked `bridge` or `tunnel` (`true`,
  `yes` or any other text but `no`) may pass over or under another point
  without joining it.
- Other properties are ignored, so a map exported from elsewhere can keep its
  own tags. Other geometry types, a key repeated within one object, and a file
  without a `LineString` are refused. A leading byte-order mark is skipped.

The command line reads the file itself. The [browser runtime](/reference/browser)
cannot read files, so the caller passes the text:
`createBrowserWorld(source, { runId, ticks, files: { "./street.geojson": text } })`.

### Size limits

The browser keeps its limit of 1,048,576 UTF-16 code units for the Simfile
itself. A map file does not count toward it. A map file has its own limit of
16,777,216 code units, enforced in the command line and in the browser alike.
The command line checks a file's size before reading it.

### Naming points

In a world with a map, every place that used a node number takes a point id:

| Key | With a map |
| --- | --- |
| `navigation.foot_starts` | `{ana: oak-1}` |
| `navigation.foot_places` | `{ana: {market: stall-1}}` |
| `navigation.foot_clearance` | `{gate: 1.1}` |
| a walk | `{from: oak-1, to: stall-1}` or `{via: [oak-1, oak-lane, market]}` |
| `via` beside an authored `path` | `[corner, bridge-end]` |
| `bodies.*.at` and `bodies.*.stall` | `west-platform` |
| `places.*.at` | `stall-1` |
| a service stop | `{id: west, at: west-platform, dwell_ticks: 2, travel_ticks: 3}` |

`navigation` keeps its other keys (`foot_spacing`, `single_file`, `changes`
and the rest) but declares no `nodes` or `links`: the map generates them.

### Walks

A walk names where it starts and ends: `walk: {from: oak-1, to: stall-1}`.
Simfile takes the [shortest way](#shortest-ways) along the ways, in their
direction. `through` steers it past other points in order:
`{from: elm-1, through: mill-corner, to: stall-2}`, or a list
`through: [a, b]`. On a two-way route the walk back retraces the way there;
where a one-way link forbids that, it takes the shortest way back, which
becomes the walk's `reverse_via`. Ride `access` and `exit`, and each `by_agent` walk,
take the same keys.

`via` (with an optional `reverse_via`) lists every point instead, when a
walk should go some other way. Consecutive points must be joined by a way in
the walking direction; a two-way route is checked in reverse too. A walk takes
`from` and `to`, or `via`, never both.

Each point's progress is its distance along the walk divided by the walk's
length.

A `via` beside an authored clearance `path` lists points the path passes. Each
is found on the path, in order, within 3 centimetres, and its progress is
where the path passes it.

A body at a point takes the point's position and heading.

### Shortest ways

Walks and service legs take the shortest way along the ways, in their
direction. Where several ways are equally long, Simfile keeps going straight:

1. The way with fewer turns wins. Going straight on through a point is no turn.
2. If they turn as often, the way that goes straight on at the first point
   where one turns and the other does not wins.
3. If they still tie, the way through the lower-numbered generated node where
   they first part wins.

### Service courses

A service stop with `at` names the point where the body stops. Simfile derives
each leg: the [shortest way](#shortest-ways) from this stop's point to the
next one's, and from the last stop back to the first. The leg passes
every point on that way, so a closure reroutes the body as described under
[navigation network and closures](#navigation-network-and-closures).

Progress along a leg is distance travelled divided by the leg's length.
Headings come from the ways: at each point a body faces along the longer
of the two segments that meet there, so it stays square to a long way and
turns on the short pieces between; where both are equally long it faces
halfway between them. A terminal turn can be a short one-way loop:

```yaml
ways:
  - west-platform > east-platform > east-loop > east-return > west-return > west-loop > west-platform
```

A line can also turn back, as a shuttle on two-way track does: `p - q` with
stops at `p` and `q`. Where its course turns back, the body keeps facing the
way it faced and drives the other way until the next turn back, so a shuttle
faces along the track the whole time. A line must turn back an even number of
times, or it would come back to its first stop facing the other way.

A point with its own heading keeps it, and every course through it uses it.
Lines settle the other headings in order of their ids. Two courses passing a
point along the same track, in either direction, agree: the point keeps the
first course's heading and the other body passes it backwards. Courses that
cross a point at an angle need the point to have its own heading. Points no
course passes face heading 0 unless given one.

### Lowering

Simfile lowers a map in a fixed way, so the same map always gives the same
network, however its points and ways are ordered in the source:

<pre class="mermaid">
flowchart TB
  inline["inline map"] --> nodes
  file["map file<br>GeoJSON"] --> nodes["each point becomes a node<br>sorted by x, then z, then y"]
  nodes --> links["each pair in a chain becomes a link<br>two for -, one for >"]
  links --> names["point names in walks, stops<br>and bodies become node numbers"]
  names --> check["checked like a<br>hand-written network"]
</pre>

1. Every point becomes a node `[x, y, z, heading]`, `y` the elevation and the
   heading in radians. Nodes are sorted by `x`, then `z`, then `y`.
2. Every pair in a chain becomes a directed link, two for `-` and one for `>`.
   Links are sorted by their node numbers and carry the way's section and
   `lanes`/`width` options.
3. Point ids in `navigation`, places, routes, bodies and stops become node numbers,
   walks become `via` markers with progress by distance, and each `at` stop
   gets its derived `path` and `via`.

The result is checked by the same rules as a hand-written network.

### Low-level form

A world without `map` may still write `navigation.nodes`, `links`, node
numbers, `[progress, node]` markers and stop `path` keyframes directly, with
headings in radians. This is the form a map lowers to. Use it for generated
worlds and for tests that pin exact keyframes; write maps by hand. A world
with a map cannot mix in node numbers.

### Map errors

Errors name the field they come from, for example
`map.ways.1: unknown point mrket`. Inside a map file the path continues into
the file, for example `map.features.3: a Point feature needs an id property`.

| Rule | Message |
| --- | --- |
| A chain with one point | `a way joins at least two points` |
| One id where two were meant | `a way joins at least two points; "oak-market" is one name, so put spaces around -` |
| A missing operator | `expected - or > between oak and market` |
| A missing point | `expected a point name after -` |
| Two operators in a row | `expected a point name after -, not >` |
| A chain that starts with an operator | `a way cannot start with -` |
| Something that is not an id or operator | `"oak>market" is not a point name; put spaces around - and >` |
| A way that is not a chain or record | `a way is a chain such as oak - market, or a record with a chain, not 12` |
| A way record without a chain | `a way record needs a chain, such as chain: oak - market` |
| A colon in a chain | `YAML reads "a - b: c" as a record because of the colon; a chain has no colon` |
| A point in another form | `a point is [x, z], [x, z, elevation] or { at: [x, z], heading: degrees }` |
| An id not in `points` | `unknown point mrket` |
| A way from a point to itself | `a way cannot join oak to itself` |
| The same directed pair twice | `oak > market is already declared by map.ways.0` |
| A chain that repeats its own pair | `this way joins market > oak twice` |
| Two points at one position | `points elm and oak share the position [25, 12]` |
| A point id repeated inline | YAML refuses the duplicate key: `Map keys must be unique` |
| A point declared twice in a map file | `point oak is declared twice, by features.0 and features.3` |
| A `Point` feature without an id | `a Point feature needs an id property` |
| An `elevation` property | `give a point's elevation as its third coordinate` |
| A tag that cannot be read | `lanes is a whole number of at least 1, not "2;3"` |
| An unknown `oneway` | `oneway is yes, no or -1, not "reversible"` |
| A near-miss | `point a (features.0) is within 3 cm of the vertex [0.3, 0] of way "Main Street" (features.2) but not on it; give them the same position to join them` |
| A stacked point | `point a (features.0) lies directly above the vertex [5, 0] of way (features.2); give them one elevation to join them, or mark the way that passes over or under bridge: yes or tunnel: yes` |
| Another geometry type | `a map holds Point and LineString features, not Polygon` |
| A repeated key | `key lanes appears twice` |
| A map file that is not JSON | `map file ./street.geojson is not valid JSON` |
| JSON that is not a feature collection | `map file ./street.geojson is not a GeoJSON FeatureCollection` |
| A map file without ways | `map file ./street.geojson has no LineString features; a map needs at least one way` |
| A coordinate system | `map file ./street.geojson names a coordinate system; a map file is in local metres and names none` |
| Longitude and latitude | `map file ./street.geojson looks like longitude and latitude; a map file is in local metres` |
| A map file missing in the browser | `map file ./street.geojson was not provided; pass its text in files["./street.geojson"]` |
| A map file missing on disk | `cannot read map file ./street.geojson` |
| A map file linked from outside | `map file ./street.geojson links outside the Simfile's folder` |
| A map file over its limit | `map file ./street.geojson exceeds 16777216 code units` |
| `nodes` or `links` beside a map | `a world with a map generates navigation.nodes and links; remove them` |
| A node number in a map world | `expected a point name, not 12` |
| A stop with both `at` and `path` | `a stop takes at or path, not both` |
| A line mixing `at` and `path` stops | `every stop of a line takes at, or every stop takes path` |
| A stop `via` beside `at` | `a stop with at derives its via` |
| No way between two stops | `no way leads from east-platform to market-west` |
| Two neighbouring stops at one point | `stops west and market are both at west-platform` |
| A point crossed at an angle | `point b is passed heading 0 and heading 90; give it a heading` |
| An odd number of turns back | `line shuttle comes back to p facing the other way, because its course turns back an odd number of times; give it a loop to turn on or another turn back` |
| A `via` point off its path | `point bridge-end is not on the path after progress 0.25` |
| A walk with both forms | `a walk takes from and to, or via, not both` |
| A walk with one end | `a walk takes both from and to` |
| A walk to where it starts | `a walk from oak to itself goes nowhere` |
| A walking pair with no way | `no way leads from oak to works` |

## Walks without routes

A place can stand at a point of the map:

```yaml
places:
  market:
    label: Market
    kind: square
    at: stall-1
movement:
  walk_speed: 1.4   # metres per second
actors:
  eli:
    walk_speed: 1.2 # this actor's own pace
```

With a walking speed, a move between two places needs no route:
`{action: move, agent: ana, to: market}` takes the [shortest way](#shortest-ways)
from where the actor stands at its place to where it will stand at the other.
Where an actor stands at a place is, in order:

1. its `navigation.foot_places` spot there,
2. its `navigation.foot_starts` spot, at the place it starts in,
3. the place's own `at` point.

The walk takes the way's length divided by the speed, rounded up to whole
ticks of simulated time (`sim_per_tick`), and at least one tick. Speeds run
from 0.3 to 3 metres per second. An actor's own `walk_speed` comes before
`movement.walk_speed`. A party walks together, each member on its own way, and
takes as long as its slowest member.

A move travels by, in order:

1. the route it names with `route:`, which never falls back to a walk;
2. a declared route between the two places, with its own `travel_ticks`;
3. a walk derived from the map.

Declared routes stay as overrides, so rides, private journeys and walks that
should go some other way keep their own entries. A derived walk is the walk
a route written as `walk: {from, to}` with the same ends would take, closures
and foot traffic included; its `presence.left` event names no route. A world
that declares no walking speed derives nothing and runs exactly as before.

An actor that holds [goals](/reference/goals) travels the same way: its
`go` act names a route, a mode, or neither.

In the [low-level form](#low-level-form) `at` is a node number. A place
point needs a map or a navigation network, and so does a walking speed.

## Named routes

A move can select a declared route by name. For example,
`{action: move, agent: kit, to: press, route: bus}` uses the bus travel time
even if a footpath serves the same places. A named route must reach the
destination from the actor's current place in its declared direction.
Routes can declare a transport mode such as `mode: bicycle`. Transit samples
and departure events identify the chosen route and its declared mode in both
browser and local runs. An explicitly named route also records its ID without
a mode. Existing unnamed moves on untyped routes keep their recording format.

## Companions

A move can take companions, for example
`{action: move, agent: kit, with: [pip], to: school, route: car}`.
Everyone boards together from the same place. If a rider is elsewhere or
already travelling, the whole group stays on its current course.

## Parking stalls

A body can declare its own parking pose, `stall: [x, y, z, heading]`, apart
from the start of any path. A body parked there departs by first pulling into
the start of its path over one tick, then follows the path as usual. A service
body may start in its stall instead of the bay of its starting stop, so a fleet
waits in distinct stalls. Bodies leaving stalls take a stop's bay one at a
time: a stall departure waits until two ticks after the last departure from
that stop. Stalls apply to bodies without walking `access` or `exit` courses.

## Service hours

A service can declare daily hours, for example
`hours: {from: "06:00", to: "23:30", depot: north-yard}`, where `depot` is one
of its stop ids and times are simulated clock time (`HH:MM`; a range may wrap
past midnight). Outside its hours no rider boards; every body finishes its leg,
keeps going along the line until it reaches the depot with nobody aboard, and
then parks in its `stall` if it has one. Its sample carries `outOfService: true`.
When the hours begin again, each body pulls out of its stall into the bay.

## Service capacity

`capacity` on a service is how many riders one body carries:
`services: {ring: {mode: tram, capacity: 40, stops: [...]}}`. A rider whose
vehicle stands at the stop with no room stays waiting, and its transit
sample carries `full: true` while that vehicle is there; riders board in the
order they set out. Without `capacity` a body carries everyone.

## Terminals and laps

A circulating service can name one of its stops as its `terminal`. Its
`dwell_ticks` sets the layover before the next departure. While a body
is there its sample includes `layoverUntil`, the earliest departure tick.
The body completes a lap when it returns after leaving the terminal. A body
starting elsewhere must visit the terminal before its first full lap begins.
Services without a terminal count laps from each body's starting stop.

## Navigation network and closures

This is the low-level form a [map](#maps) lowers to.
An optional `navigation` network connects physical body poses for detours.
Each `nodes` row is `[x, y, z, heading]`. Each directed `links` row is
`[fromNode, toNode]` with an optional third value naming a shared section.
A clearance path or service stop can mark its network portion with
`via: [[pathProgress, nodeIndex], ...]`. A return path can use `reverse_via`.
The first and last markers leave the authored approach and arrival intact.
A declaration such as `changes: [{tick: 3, section: east, closed: true}]`
under `navigation` closes all links in that section. At the next forward
junction, affected bodies take the shortest available directed route to their
original exit, or wait until there is a way through. A body already inside a
section can finish crossing it, including a body that departs from a stop
inside a closed section. Passengers stay aboard through a detour.

## Skipped stops

A service body whose next stop has no route left continues to the first later
stop it can still reach, in line order, and skips the stops in between. Its
sample then lists them as `skipping: [stopId, ...]`, with `nextStop` naming
the stop it is heading for. If no stop is reachable from its lane, the body
turns onto the nearest lane facing the other way within 6 metres from which
a later stop is reachable. A skipped stop is served again on the next pass
once its road reopens. Riders waiting there keep waiting and board then;
riders aboard whose stop was skipped stay aboard until it is served. A
private body with no route still waits, as before.

## Walking courses

A route can assign `walk: {via, reverse_via?}` using the same node indices
(in a world with a map, [walks](#walks) name their ends instead)
and section closures. A blocked walker waits at a reachable boundary. For
scheduled rides, optional `ride.access` and `ride.exit` use this walking
format and the declared transfer durations. For a private body, optional
`access` and `exit` in its clearance binding use the stationary portions
at either end of the car course. The car waits in its bay for the party and
can park at the destination before the party finishes walking. A reverse
trip swaps the physical transfers. Without explicit return markers the
walker follows the forward markers in reverse.

## Foot traffic

Set `navigation.foot_spacing` to a positive center-to-center distance in the
same units as the network. Walkers then reserve physical space during each
simulation step. On broad links they keep right. List section IDs under
`navigation.single_file` to let only one direction use a narrow passage at a
time. Intersecting approaches yield at junctions. A sparse `foot_clearance`
map can give individual nodes a local body diameter. Diameters interpolate
along links. The required distance between two centers is half the sum of
the two diameters. A course may give individual
members of the same party their own endpoints through
`by_agent: {actor_id: {via, reverse_via?}}`.

## Walkway lanes

A navigation link can end with options that describe the walkway it
follows: `[from, to, {lanes: 2}]`, or with a section,
`[from, to, east, {width: 3.5}]`. `lanes` is a whole number of at least 1 and
`width` is the walkway width in network units. Both only affect foot traffic
under `foot_spacing`.

Walkers pass each other on lanes offset to either side of the link's centre
line. One lane, or a width of no more than about one body diameter, makes the
link single file: only one direction uses it at a time, like a `single_file`
section. More lanes or more width move the passing lanes further apart, up to
1.15 body diameters from the centre. A link without options uses an offset of
0.57 body diameters. Lanes stay centred at the source, the destination and
narrow passages, and open corners between links are mitred so walkers do not
cut across them.

## Standing places

`navigation.foot_starts` maps initially present actors to their occupied node.
`navigation.foot_places` optionally maps an actor and destination place to a node,
for example `{rider: {office: 12}}`. An arrival without a foot course waits in
transit with `awaitingPlace: true` for that space. The arrival records its
`at` position and `footPlacement: true`, then holds the position until departure.
A complete foot course that reaches a place holds its final position until
that actor leaves. A service passenger holds their waiting spot until boarding.
If the door is occupied when someone needs to alight, the service stays at
the stop until they can step out. Older worlds opt in by adding `foot_spacing`.

## Interest management

Foot traffic uses interest management by default: a walker that no other body,
claim, door, stop or closure can reach during a tick follows its route without
collision work, and the run is identical to one at full detail. Set
`navigation.foot_detail: full` to always simulate in full for comparison, and
`navigation.foot_interest` to add metres of margin to every interest region.
See [`docs/FOOT_INTEREST.md`](https://github.com/noopolis/simfile/blob/main/docs/FOOT_INTEREST.md).

A [cohort](/reference/goals#cohorts) member keeps no spot at the places it
goes to: it goes indoors on arrival and waits indoors, at the place's point,
until there is room to step out. Under the default `foot_detail: adaptive`,
cohort members run at full physical detail (spacing, queues, platform placement
and door clearance) only within `navigation.detail_radius` (Simfile 0.2, in
metres, requires `foot_spacing`, default `30 * foot_spacing`) of an in-world
observer: a named actor (any actor with its own policy, mind or declared
presence) or a place, stop or body measured by a rule, generator, probe, marker
or granted sense (`sense:<place>`). Elsewhere cohort members run coarse: they
keep their trips, timings, vehicle capacity and counts while passing through
each other and skipping spacing work. Set `foot_detail: full` to force full
spacing for every cohort member everywhere. In `simfile view`, crowd members
inside the current camera bounds are placed on demand from the run seed for
drawing only, so the viewer camera never changes the run or ledger.
`navigation.trip_detail` (`crowd` by default, or `everyone`) decides how much
of the crowd's travel is recorded; see
[ledger detail](/reference/goals#ledger-detail).

With `navigation.flow_groups: true`, cohort members who take no private vehicle
travel as counts on the links, in groups that share their places and leave
together. `navigation.outings` adds the world's daily rhythm beyond each
cohort's goals: each `{ id, share, at, spread_minutes, stay_minutes, from }`
sends `share` of every start-and-away pair of places out (from `start`, the
default, or `away`), arriving around wall-clock `at`, and back after
`stay_minutes`. A world without outings has none. Nobody is out on two
outings at once, and `sample.crowd` counts each person once: out with an
outing or home with their own group.

## Walking samples

A walking transit sample carries `at` and, for motion, a `trail` of physical
poses with matching `trailTimes` in the interval from zero to one. Turns and
holds have their own timestamps. Arrival and boarding events retain the last
foot interval. A private trip's `footSegments` gives the access and egress
windows within a tick, including ticks shared with driving.
Crowd holds report `navigation: "crowded"`. A person who cannot enter the
first node reports `awaitingEntry: true` until there is room. A positive
first `trailTimes` value records admission partway through a tick. On the
interval where a passenger steps off a service, `exitBody` identifies the
vehicle they occupied until that time.

## Movement profiles, classes, and timed openings

Worlds that move heterogeneous actors or vehicles declare top-level
`movement_profiles` (each with `speed`, optional `size` `[length, width, height]`,
traversable link `classes`, resting place `rest_classes`, `yield_priority`,
optional `altitude` `[min, max]`, and optional `switch_to` target profiles).
Assign a profile via `profile` on `access` sets, `actors`, `cohorts`, or
`bodies`, and tag `map.ways` / `navigation.links` and `places` with `classes`
(plus optional `places.<id>.rest_capacity` limits per profile).

`navigation.openings` declares compact cyclic schedules on a `section` or
`node` (`cycle_ticks`, `open_ticks`, optional `offset_ticks` and `classes`
matching mover classes only). Approaching governed movers wait at a closed
opening (`navigation: "waiting"`, `hold: "waiting"`) instead of rerouting. When
`movement_profiles` is declared, every profile enforces physical spacing on
links and yields deterministically at shared nodes (using center-distance
vertical separation), full resting places hold (`hold: "full"`) or divert
replanning movers to open alternatives, `switch_to` enables multi-leg mid-trip
profile switching (`profile.switched`), and samples include
`flows: { byProfile, byCorridor }` (plus `byCohort`, `byProfile`, and
`byCorridor` on `sample.crowd`). See `specs/MOVEMENT_PROFILES.md`.
