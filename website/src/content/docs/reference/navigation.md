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

### Inline map

```yaml
map:
  points:
    oak: [25, 12]          # [x, z]
    market: [60, 50]       # ground level, y = 0
    works: [114, 3, 16]    # [x, y, z]
    depot: [130, 0, 16, 90] # [x, y, z, heading in degrees]
  ways:
    - oak - market - works
    - market > depot
    - chain: works - depot
      name: canal-bridge
      lanes: 1
      width: 1.2
```

`points` maps a point name to `[x, z]`, `[x, y, z]` or `[x, y, z, heading]`.
Names use the Simfile identifier form. `ways` is a list. Each entry is a
chain, or a record with the chain in `chain` and any of `name`, `section`,
`lanes` and `width`.

### Way chains

```text
chain := point (" - " point | " > " point)+
```

Tokens are separated by whitespace. `a - b` is two-way: it joins
`a` to `b` and `b` to `a`. `a > b` is one-way, from `a` to `b`. A chain joins
each neighbouring pair in turn, so `a - b > c` is two-way from `a` to `b` and
one-way from `b` to `c`. Operators need whitespace on both sides, because
names can contain dashes: `oak-lane - market` joins two points, while
`oak-lane-market` is one name.

Ways that share a point meet there; that is how junctions are made. There
is no other way to connect two ways.

A way record's options apply to every link of its chain:

- `name` names the way. Its links form a section of that name, so a
  closure such as `changes: [{tick: 40, section: canal-bridge, closed: true}]`
  closes the whole way, and `single_file: [canal-bridge]` narrows it.
  Several ways may share a name; they then close together.
- `section` puts the links in a section with another name, for example to
  close several differently named ways as one.
- `lanes` (a whole number of at least 1) and `width` (metres) describe the
  walkway, as in [walkway lanes](#walkway-lanes).

### Map file

```yaml
map: ./street.geojson
```

`map` can instead name a GeoJSON file, relative to the Simfile. The reference
starts with `./`, ends in `.geojson` or `.json`, and does not leave the
Simfile's folder. A world uses either an inline map or a map file, never both:
`map` is one or the other.

The file is a `FeatureCollection` in local planar metres. GeoJSON positions
are `[x, z]` or `[x, z, elevation]`, so the second number is the Simfile's
`z` and the third is its `y`.

- A `Point` feature is a named point. It needs a `name` property and may
  carry `elevation` (metres) and `heading` (degrees). A third coordinate is
  also an elevation; if both are given they must agree.
- A `LineString` feature is a way through its coordinates. Its optional
  properties are `name`, `section`, `lanes`, `width` and `oneway`. With
  `oneway: true` it runs only in coordinate order; otherwise it is two-way.
- A way vertex at the exact position of a named point passes through that
  point. Any other vertex is an unnamed point. Unnamed points join ways
  like named ones but cannot be referred to from the Simfile.
- Other properties are ignored, so a map exported from elsewhere can keep its
  own tags. Other geometry types are refused.

The command line reads the file itself. The [browser runtime](/reference/browser)
cannot read files, so the caller passes the text:
`createBrowserWorld(source, { runId, ticks, files: { "./street.geojson": text } })`.

### Size limits

The browser keeps its limit of 1,048,576 UTF-16 code units for the Simfile
itself. A map file does not count toward it. A map file has its own limit of
16,777,216 code units, enforced in the command line and in the browser alike.

### Naming points

In a world with a map, every place that used a node number takes a point name:

| Key | With a map |
| --- | --- |
| `navigation.foot_starts` | `{ana: oak-1}` |
| `navigation.foot_places` | `{ana: {market: stall-1}}` |
| `navigation.foot_clearance` | `{gate: 1.1}` |
| walking `via` and `reverse_via` | `[oak-1, oak-lane, market]` |
| `via` beside an authored `path` | `[corner, bridge-end]` |
| `bodies.*.at` and `bodies.*.stall` | `west-platform` |
| a service stop | `{id: west, at: west-platform, dwell_ticks: 2, travel_ticks: 3}` |

`navigation` keeps its other keys (`foot_spacing`, `single_file`, `changes`
and the rest) but declares no `nodes` or `links`: the map generates them.

A walking course is the list of points it passes. Each point's progress is its
distance along the course divided by the course's length. Consecutive points
must be joined by a way in the walking direction; a two-way route is
checked in reverse too.

A `via` beside an authored clearance `path` lists points the path passes. Each
is found on the path, in order, within 3 centimetres, and its progress is
where the path passes it.

A body at a point takes the point's position and heading.

### Service courses

A service stop with `at` names the point where the body stops. Simfile derives
each leg: the shortest way along the ways, in their direction, from this
stop's point to the next one's, and from the last stop back to the first.
Ties go to the way through lower-numbered generated nodes. The leg passes
every point on that way, so a closure reroutes the body as described under
[navigation network and closures](#navigation-network-and-closures).

Progress along a leg is distance travelled divided by the leg's length.
Headings come from the ways: at each point a body faces along the longer
of the two segments that meet there, so it stays square to a long way and
turns on the short pieces between; where both are equally long it faces
halfway between them. A terminal turn is therefore a short one-way loop:

```yaml
ways:
  - west-platform > east-platform > east-loop > east-return > west-return > west-loop > west-platform
```

A point with its own heading keeps it, and every course through it uses it.
Points no course passes face heading 0 unless given one.

### Lowering

Simfile lowers a map in a fixed way, so the same map always gives the same
network, however its points and ways are ordered in the source:

1. Every point becomes a node `[x, y, z, heading]`, heading in radians.
   Nodes are sorted by `x`, then `z`, then `y`.
2. Every pair in a chain becomes a directed link, two for `-` and one for `>`.
   Links are sorted by their node numbers and carry the way's section and
   `lanes`/`width` options.
3. Point names in `navigation`, routes, bodies and stops become node numbers,
   walking progress becomes distance along the course, and each `at` stop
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
the file, for example `map.features.3: a Point feature needs a name property`.

| Rule | Message |
| --- | --- |
| A chain with one point | `a way joins at least two points` |
| A missing operator | `expected - or > between oak and market` |
| A missing point | `expected a point name after -` |
| Two operators in a row | `expected a point name after -, not >` |
| A chain that starts with an operator | `a way cannot start with -` |
| Something that is not a name or operator | `"oak>market" is not a point name; put spaces around - and >` |
| A name not in `points` | `unknown point mrket` |
| A way from a point to itself | `a way cannot join oak to itself` |
| The same directed pair twice | `oak > market is already declared by map.ways.0` |
| Two points at one position | `points elm and oak share the position [25, 0, 12]` |
| A point name repeated inline | YAML refuses the duplicate key: `Map keys must be unique` |
| A point declared twice in a map file | `point oak is declared twice, by features.0 and features.3` |
| An unnamed `Point` feature | `a Point feature needs a name property` |
| Another geometry type | `a map holds Point and LineString features, not Polygon` |
| A map file that is not JSON | `map file ./street.geojson is not valid JSON` |
| JSON that is not a feature collection | `map file ./street.geojson is not a GeoJSON FeatureCollection` |
| A `Point` with a third coordinate and an `elevation` that differ | `point oak gives two elevations, 1 and 2` |
| A map file missing in the browser | `map file ./street.geojson was not provided; pass its text in files["./street.geojson"]` |
| A map file missing on disk | `cannot read map file ./street.geojson` |
| A map file over its limit | `map file ./street.geojson exceeds 16777216 code units` |
| `nodes` or `links` beside a map | `a world with a map generates navigation.nodes and links; remove them` |
| A node number in a map world | `expected a point name, not 12` |
| A stop with both `at` and `path` | `a stop takes at or path, not both` |
| A line mixing `at` and `path` stops | `every stop of a line takes at, or every stop takes path` |
| A stop `via` beside `at` | `a stop with at derives its via` |
| No way between two stops | `no way leads from east-platform to market-west` |
| Two neighbouring stops at one point | `stops west and market are both at west-platform` |
| A point passed in two directions | `point east-loop is passed heading 90 and heading 270; give it a heading` |
| A `via` point off its path | `point bridge-end is not on the path after progress 0.25` |
| A walking pair with no way | `no way leads from oak to works` |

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
