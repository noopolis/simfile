---
title: Movement and Navigation
description: Routes, services, bodies, navigation networks and foot traffic in a Simfile.
---

These keys describe how actors and bodies move between places. They run the
same way in `simfile run --local` and in the [browser runtime](/reference/browser).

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
