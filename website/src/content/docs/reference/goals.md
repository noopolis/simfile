---
title: Actors and Goals
description: Actors that hold goals, their rules of thumb, the goal_seeker policy, senses, notices, the go act, route planners, cohorts and ledger detail.
---

An actor can hold **goals**: a place and a time, such as "at the works by 09:00".
A goal is never a departure order. The actor decides when to leave, and its
trip can run late on the way. The same goals, senses and acts serve every
kind of actor: a deterministic policy, a stochastic one, and an external
agent that reads and acts for itself.

```yaml
policies:
  commuter:
    kind: goal_seeker
    margin: 5m
    modes:
      tram: 2
access:
  commuter:
    senses: [sense:agenda, sense:here]
    affordances: [affordance:go]
actors:
  hal:
    policy: commuter
    walk_speed: 1.3
    access: commuter
    goals:
      - at: works
        by: "09:00"
        late: 5m
        stay: 8h
        takes: { about: 20m, error: 5m }
      - at: home
        not_before: "17:00"
presence:
  hal: home
```

An actor with goals needs a `policy` and a place in `presence` to start
from. What it may sense and do is written on it, in the one place every
permission lives: an [`access` set](/reference/simfile#access) it names, and any
`senses` and `affordances` it adds. Its walks come from the map at its `walk_speed`
([walks without routes](/reference/navigation#walks-without-routes)); its rides
and other declared routes stay available as routes.

## Actors

`actors` maps an actor id to:

| Key | Value |
| --- | --- |
| `walk_speed` | Its own walking speed in metres per second, 0.3 to 3. |
| `policy` | A policy id from `policies`, or `agent` for an external agent. |
| `access` | The name of an [access set](/reference/simfile#access) it holds. |
| `senses` | Senses it holds besides its access set: `sense:agenda`, `sense:here`, `sense:instrument/<id>` for a [route planner](#route-planners), and world-surface senses when it has an `entity`. |
| `affordances` | Affordances it holds besides its access set: `affordance:go`, and world-surface affordances when it has an `entity`. |
| `entity` | A local `entity:<id>`: the world server seats this actor, an AI agent's mind, as a participant. |

An AI agent is an actor like any other: `policy: agent`. With a place in
`presence` it has a body here, holds goals and acts through `go`. Without one it
is a mind the world server seats through its `entity`, holding only
world-surface senses and affordances and no goals.

```yaml
actors:
  ana: { policy: agent, entity: entity:ana, access: commuter, goals: [{ at: works, by: "09:00" }] }
  analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }
presence:
  ana: home
```
| `goals` | A list of goals, in the order it pursues them each day. |

## Goals

| Key | Value |
| --- | --- |
| `at` | The place id. (A place's own `at` is a map point; a goal's is a place.) |
| `by` | The deadline, a time of day (`"09:00"`). Without it the actor leaves as soon as the goal opens. |
| `early` | How far ahead of `by` it may arrive; it never leaves earlier than that allows. |
| `late` | How far past `by` still counts as on time. Default `0s`. |
| `give_up` | How long after `by` (or after the opening, without `by`) the goal ends missed. Default `1h`, never less than `late`. |
| `not_before` | The time of day the goal opens. |
| `days` | `{every, on}`: day `d` is kept when `d mod every` is in `on`, such as `{every: 7, on: [0, 1, 2, 3, 4]}`. Default: every day. |
| `stay` | How long it stays once there, before the next goal of the day may open. |
| `takes` | The actor's own [rule of thumb](#rule-of-thumb) for the trip: a duration (`1h`), or `{about, error}` when its belief may be off by up to `error`. |
| `through` | [Waypoints](#waypoints), in order: a place, or `{at, detour}` for one passed unless it costs more than `detour`. |

### Time

There is one world clock. Day `d` is `floor(sim_time / 24h)`, and clock
times are times of day. Each goal opens one instance per kept day: at
`not_before`, else when the day's previous goal ends (its arrival plus
`stay`, or the moment it was missed), else at midnight. Its deadline is that
day's `by`, or the next day's when `by` comes before `not_before`, so
`{at: home, by: "01:00", not_before: "23:00"}` crosses midnight. A late
previous goal never moves a deadline to the next day: the actor leaves as
soon as the goal opens, and it ends late or missed.

| Arrival | Outcome |
| --- | --- |
| By `by + late` | `goal.met` |
| After `by + late`, before `by + give_up` | `goal.late`, with `minutes_late` past `by` |
| None before `by + give_up` | `goal.missed`; a trip under way continues |

A goal that opens where the actor already is, is met at once. The outcome
events carry `goal` (its index), `day`, `place`, `tick`, `by` and `arrived`
in simulated seconds. They are mechanical and rules and probes can match
them: `when: {event: goal.missed, actor: hal}`.

## Rule of thumb

Nobody needs a planner to get somewhere on time. In a world with no
[route planner](#route-planners), and by default in any world, an actor
leaves by its own rule of thumb: "it takes about an hour, so leave around
eight". `takes` writes that belief on the goal. It is the actor's, not the
world's: it may be wrong, and `{about: 50m, error: 20m}` makes it wrong by
a seeded draw of up to twenty minutes either way, once per actor and goal
(`SHA-256(run_seed:goal:<actor>:<goal>:thumb)`). Experience then refines
it: each trip moves the actor's habit toward the time the trip really took.
So an actor whose rule overestimates arrives early, one whose rule
underestimates arrives late, and both drift toward the truth day by day
without ever reading it. A goal without `takes` starts from the map's own
reckoning instead: the way's length at the actor's walking speed, or a
declared route's `travel_ticks`, with no crowds, closures or waits.

```yaml
goals:
  - { at: forum, by: "09:00", late: 5m, takes: 1h }                       # early: the walk is 50m
  - { at: forum, by: "09:00", late: 5m, takes: 40m }                      # late, until habit learns
  - { at: forum, by: "09:00", late: 5m, takes: { about: 50m, error: 20m } } # off by its own draw
```

The `rule-of-thumb` fixture (`fixtures/maps/rule-of-thumb`) is exactly that
town, with no planner installed.

## The goal_seeker policy

`policies` maps a policy id to a built-in policy. The one kind is
`goal_seeker`, with a closed parameter set:

| Key | Value |
| --- | --- |
| `estimate` | `habit` (default): its [rule of thumb](#rule-of-thumb), refined by experience. Or `planner`, to ask a [route planner](#route-planners) the world installs. |
| `planner` | With `estimate: planner`, the instrument it asks. Its actor must be granted `sense:instrument/<planner>`. |
| `margin` | Extra time it leaves ahead: a duration, or drawn per trip with `uniform: [a, b]`, `normal: [mean, deviation]` or `exponential: mean`. Default `0s`. |
| `learn` | How far one trip moves a habit, 0 to 1. Default `0.5`. |
| `modes` | A preference per mode, such as `{tram: 2, walk: 1}`; unlisted modes count 1 and `0` never. Each must be a mode of this world (`walk`, or a service's or route's `mode`), and not every mode may be `0`. |
| `replan` | `true` to change course on the way when a sensed hold stops it (see below). Default `false`: it sits every hold out. |

It works toward the open or coming goal with the earliest deadline that is
somewhere else. For each way the map offers (declared routes in id order,
then the derived walk, way id `walk`) its estimate is its habit for that way,
which starts from the goal's `takes` (with its drawn error), else from the
way's free-flow time. `takes` is a belief about the trip as the actor
usually makes it, by the way the map makes best for it; other ways are
believed in proportion to the map, so a rule of thumb never makes every way
look alike. It picks the way whose estimate divided by
its mode preference is least, so a preferred tram can beat a quicker walk.
It leaves when now is at least `by - estimate - margin`, never before the
goal opens, and never more than `early` ahead. On arrival its habit moves
toward the trip's real time: `habit + learn * (actual - habit)`. It goes by
the way id it chose, so it travels that way and learns under it. If the
world refuses its act, it is asked again at once and tries another way. A
goal with waypoints is walked through them, and its habit is kept apart
from the plain walk's.

With `replan: true` it [replans](#on-the-way) on the way, only on what it
senses: held by a closure it cannot pass, it turns back when the map offers
another way from where it set out; finding its vehicle full, it walks on from
the stop. It avoids the way that failed until that goal ends. Crowds and
waits it sits out.

With `estimate: planner`, in a world that installs a planner, it asks the
planner instead, once per mode it
prefers: for the journey that leaves last and still arrives by `by - margin`
(or, when that has passed or the goal has no `by`, the one that arrives
first from now). The journey whose lead time divided by the preference of its
first ridden mode is least wins, a journey in time before a late one, and it
leaves when that journey leaves. Its act names the journey's first leg and
cites the answer's `lookup`, so the departure records it. When a journey
changes at a place, it arrives there and asks again. With no answer it falls
back on habit. Each new snapshot is a notice, so it asks again at most once
per `refresh`.

A fixed margin makes it deterministic: the same situation gives the same
act. A drawn margin makes it stochastic: each trip draws from its own
stream, `SHA-256(run_seed:goal:<actor>:<goal>:<day>:margin)`, so the same
seed repeats it and each day draws anew.

A policy reads only its granted senses, its notices, its own habit and its
own draws: never truth, the future or another actor's state. Validation
refuses a policy that reads a sense or uses an affordance its actor is not
granted.

## Senses

| Sense | Reads |
| --- | --- |
| `sense:agenda` | The actor's goal instances of yesterday, today and tomorrow: `goal`, `day`, `at`, `opens`, `by`, `early`, `late`, `give_up`, `takes` (when authored) and `state` (`upcoming`, `open`, `met`, `late`, `missed`). |
| `sense:here` | `{place}`, or `{travelling: {from, to, progress, hold, passed}}` where `hold` is `crowded`, `blocked`, `awaiting_place`, `awaiting_entry`, `waiting` for a vehicle or `full` (one stands at the stop with no room), and `passed` lists the waypoints passed so far. |
| `sense:instrument/<id>` | A route planner's latest snapshot: `instrument`, `snapshot`, `published_tick`, `sampled_tick` and the `closed` sections it knows. Given a query `input`, also its `answer`. |

## Notices

A notice is a change in a granted sense, found by comparing two readings:
`goal.added`, `goal.opened`, `goal.met`, `goal.late`, `goal.missed`,
`here.left`, `here.arrived`, `here.held`, `here.moving`, `here.passed` (a
waypoint) and `instrument.published` (a planner's new `snapshot`). Progress along
the way is read, never noticed. Nothing tells an actor about a closure ahead
that it cannot sense.

A mechanical policy is asked at the end of a tick when it has notices or its
requested decision time has come, and its acts land at the start of the
next tick, after agents' acts, in actor id order. The first decisions follow
tick 0. An agent gets the same notices in its agenda. They are numbered and the last
256 are kept; reading never removes them. Pass the `cursor` from a reading
as `since` to get only newer ones; a reader that fell behind is told how many
it `lost`.

## The go act

`affordance:go` moves the actor along the one movement path rule moves use.
Its input is `{to, route?, mode?, lookup?, query?, through?, replan?}` and nothing else. `route` is a way id: a
declared route's id, or `walk` for the walk derived from the map (so, in a world with
policies, no route may be called `walk`). Without it, `mode` takes the first way of that
mode, else the first way the map offers. `lookup` and `query` cite a [planner
answer](#recorded-lookups) the go follows. `through` lists
[waypoints](#waypoints). A policy returns it; an agent sends it. A go from an
actor already on its way changes its course ([on the way](#on-the-way)).

An agent (`policy: agent`) acts through queued world acts, from
`simfile run --acts` or the browser's `step(acts)`:

```json
[
  {
    "at_tick": 1497,
    "act_id": "bo-go-1",
    "action": "affordance:go",
    "input": { "to": "works" },
    "actor": "bo",
    "principal_id": "agent:bo"
  }
]
```

The act is ledgered as an agentic `world.act`, and the departure names it as
its cause. Refused when queued: `not_authorized` (not an agent granted
`affordance:go`), `invalid_input` (another key), `unknown_place`, and
`unknown_route` (a route that does not reach the place, or a declared route
with `through`); a `lookup` that is not a lookup id of a planner the agent is
granted, a `lookup` without its `query` (or the reverse), and a malformed or
empty `through`, are `invalid_input`. Refused at its
tick, with no event: `already_travelling`, `already_there`, `unknown_mode`,
`no_way` and `lookup_mismatch`. Simfile never wakes an agent and has no fallback for one: a
silent agent stays where it is and its goal ends `goal.missed`.

An agent reads its senses through the session's `observe(actor, sense, since?)`,
in the browser as `world.observe(actor, sense, since?)`. A sense it is not
granted is refused `not_granted`.

Validation also warns of an agent with goals but no `affordance:go`, and of
a goal with no declared route or derived walk to its place.

## Waypoints

`through` on a goal or a go lists places to pass on the way, in order. A
plain place is required. `{at: park, detour: 10m}` is soft: "through the park
unless that costs more than ten minutes".

```yaml
goals:
  - { at: works, by: "09:00", through: [market, { at: park, detour: 10m }] }
```

A trip with waypoints is one walk: the map's shortest way from where the
actor stands through each waypoint's spot (its `foot_places` spot there, else
the place's point) to the goal, at the actor's walking speed. Soft waypoints
are settled in order: each is kept when the walk through it, the waypoints
kept before it and every later required one is at most `detour` longer than
the walk without it. The world settles them on the map as declared; a
[route planner](#route-planners) asked with `through` settles them on what it
knows, and its answer's leg lists the waypoints it kept. A declared route
passes no waypoints, so `through` with any `route` but `walk` is refused.
The departure records the waypoints kept as `through`; `sense:here` lists
those passed, and each one passed is a `here.passed` notice.

## On the way

Trips run late on their own: crowds hold walkers, closures stop them, a
rider who reaches the stop after its vehicle has gone waits for the next,
and a vehicle with no room leaves a rider waiting (a service's
`capacity`, see [service capacity](/reference/navigation#service-capacity)).
Each shows in `sense:here` as a hold, and so becomes a notice.

An actor replans only on what it senses, and every kind does it the same
way: it acts `go` again with `replan: true`. Nothing changes course unless it
says so: a go mid-way without it is refused `already_travelling`, as in
worlds before replanning, and a `goal_seeker` replans only with its own
`replan: true`. A go from an actor on foot (walking, walking to its
stop, or waiting there) leaves its way where it stands and walks the map's
shortest way from there, through any waypoints, to the place it names. Its
trip keeps its origin and is recorded as `presence.rerouted` (`agent`,
`from`, `to`, `tick`, `route: walk`, `hold`, `through`, `at`), caused by the
tick's `clock.sync` or the agent's `world.act` and, when a closure held it,
by the `navigation.closed` event of each closed section on the rest of its
way. Only a walk can start mid-way: a go
naming another way, or from a rider aboard a vehicle or on a walk shared
with others, is refused `already_travelling`. A trip changed on the way
teaches no habit.

```json
{ "at_tick": 536, "act_id": "ana-back", "action": "affordance:go",
  "input": { "to": "home", "route": "walk", "replan": true }, "actor": "ana", "principal_id": "agent:ana" }
```

## Route planners

A route planner is optional technology a world installs as an instrument,
like a weather station: an ancient world has none and its people leave by
[rule of thumb](#rule-of-thumb); a modern one may install a journey planner
as good as a phone's. A world has no planner unless it declares one under
`instruments`, worlds without one run fully, and only actors granted
`sense:instrument/<id>` can ask it. Its `latency`, `refresh` and `error` set
its quality, so two worlds can install planners of different quality. It
answers "how do I get there" from what it knows, never from the true future.

```yaml
instruments:
  planner:
    kind: route_planner
    latency: 10m
    refresh: 5m
    error: 2m
policies:
  planning: { kind: goal_seeker, estimate: planner, planner: planner }
```

| Key | Value |
| --- | --- |
| `kind` | `route_planner`. |
| `latency` | How old the closures it knows are. Default `0s`. |
| `refresh` | How often it publishes a snapshot; more than `0s`. |
| `error` | Optional. Each answer's duration moves by a seeded draw of up to this much, either way. |

**What it knows.** The map and the asker's own walking speed and standing
spots, every declared route's `travel_ticks`, the stops, `dwell_ticks`,
`travel_ticks` and hours of every line, and the closures in force `latency`
ago. It never knows crowds, holds, where a vehicle really is, skipped stops or
the future, and that is its error.

**Snapshots.** Every `refresh` ticks from tick 0 it publishes a snapshot, the
mechanical event `instrument.published` with `snapshot` (numbered from 1),
`published_tick`, `sampled_tick` (`latency` earlier; before tick 0 it knows
the map as declared) and the `closed` sections it knows then. A new snapshot
is a notice to every actor granted the planner.

**Queries.** A query is `{from?, to, arrive_by?, depart_at?, mode?, through?}`: places,
and times in simulated seconds. `from` defaults to where the asker stands;
without `arrive_by` the journey leaves at `depart_at`, else now. `mode` keeps
the journey to ways of that mode and walks, and must be a mode of this
world; `through` makes it one walk through those [waypoints](#waypoints).
Other keys, unknown places, both
times, or a negative time are `invalid_input`.

**Answers.** An answer is the journey that leaves last and still arrives by
`arrive_by`, or the one that arrives first from `depart_at`; ties go to fewer
legs. It carries `lookup`, `snapshot`, `depart`, `arrive`, `duration`, the
drawn `error` if any, and `legs`, each `{from, to, way, mode, depart,
arrive}`. A journey may change at places on the way; each change takes a
tick. A ride leg adds `ride: {line, board, alight, boards, wait}`: its time
is the access, the wait for the timetabled vehicle, the ride with its stops'
dwells, and the exit. An answer is a pure function of the snapshot and the
query (the asker's speed and spots included), cached per snapshot: the same
query against the same snapshot always gets the same answer, and the noise
draws from `SHA-256(run_seed:<instrument>:<snapshot>:<query hash>:0)`, so
who else asked, and how often, changes nothing.

An agent queries through `observe(actor, "sense:instrument/planner", since,
input)`; the reading carries the snapshot, its `answer` (or `null` when no
journey gets there) and the canonical `query` to cite it with.

### Recorded lookups

A lookup that leads nowhere is never recorded. When a departure follows one
(a `goal_seeker`'s act, or an agent's go naming it in `lookup`), the world
first ledgers `instrument.answered` with the `query`, the `answer` and the
`lookup`, caused by the snapshot's `instrument.published`, and the departure
cites it as a cause and carries the `lookup`.

An agent cites an answer with its `lookup` id
(`<instrument>:<snapshot>:<hash>`) and the canonical `query` its reading
returned beside the answer. The world recomputes the answer from that query
and the snapshot at the act's tick, never from what anyone else asked, so
the same seed and acts always give the same ledger. The citation is the
agent's own and must describe its go: a query with another actor's walking
speed or spots, one that does not match its id, or an answer whose first leg
does not go where the go goes by the way it names, is refused at its tick
`lookup_mismatch`. A lookup holds until two snapshots later; a go citing an
older one still moves, without the cause, and its result says
`lookup_expired`.

## Cohorts

A **cohort** is a group with a count. Each member is drawn from the run seed,
so no member is written in the file and five thousand people are a dozen
lines.

```yaml
cohorts:
  residents:
    count: 5000
    policy: commuter
    access: commuter
    params:
      walk_speed: { uniform: [1.1, 1.7] }
      margin: { uniform: [10s, 60s] }
    anchors:
      home: [oak, elm, rose, mill]
      work: { works: 3, library: 1, cafe: 1, market: 2 }
    goals:
      - { at: work, by: { uniform: ["07:30", "09:30"] }, late: 10m, stay: { normal: [8h, 30m] } }
      - { at: home, not_before: { uniform: ["16:30", "18:30"] } }
```

| Key | Value |
| --- | --- |
| `count` | How many members, 1 to 100,000. |
| `seed` | The name of its draw streams; defaults to the cohort id. Two cohorts may not share one. |
| `policy` | A mechanical policy from `policies`; never `agent`. |
| `start` | The anchor each member is at on day 0; defaults to the first anchor. |
| `access` | The [access set](/reference/simfile#access) every member holds; `senses` and `affordances` on the cohort add to it. Checked against the policy like an actor's; never a world-surface resource. |
| `params` | The policy's own parameters, each drawn once per member. |
| `anchors` | Named places, as a list (equal weights) or a weight per place, drawn once per member. An anchor may not share a place's id. |
| `goals` | Goals every member holds. `at` is a place, an anchor (each member's own) or weighted places drawn per day; `by`, `not_before` and `stay` may be distributions, drawn per member per day. |

**Members** are `<cohort>.<index>`, from 0: `residents.1432`. The dot is
outside the identifier grammar, so a member id never collides with a named
actor; `event:` filters take it as `actor:`, and a presence id of that form is
refused. Members come after named actors, by cohort id then index.

**Values.** A drawn value is fixed, or `uniform: [low, high]`,
`normal: [mean, spread]` or `exponential: mean`, read in the field's own form:
durations for `margin` and `stay`, times of day for `by` and `not_before`
(a normal's spread is a duration), numbers for `walk_speed` and `learn`. Each
draw is clamped to its field's bounds: margins and stays at least 0,
`walk_speed` 0.3 to 3 m/s, `learn` 0 to 1, times within the day.

**Parameters.** `goal_seeker` takes `margin` (a margin fixed for the member,
replacing the policy's), `walk_speed` and `learn`. Any other parameter is
refused.

**Draws.** Setup draws key `SHA-256(run_seed:<kind>:<cohort seed>:<index>:<key>)`
(kinds `param` and `anchor`); a member's goal draws key
`SHA-256(run_seed:goal:<cohort seed>:<index>:<goal>:<day>:<key>)`. Each
member's draws depend only on its index, so growing a cohort keeps its first
members, and adding a cohort changes no other draw.

**Rules** move named people only: a rule `move` naming a member is refused.

**At rest.** A member holds no presence, transit or foot state until it sets
out, and none again once it arrives: it goes indoors at the place's point
and keeps no spot on the street. It is woken only when something is due for
it (an opening, a give-up, a new day, a decision time it asked for, a planner
snapshot it is wired to, an arrival) or while it travels, so idle members
cost nothing per tick. A member learns of the next day's goals at its own time
of the day before, spread across members, so a cohort does not wake at once
at midnight. Samples list named people in `occupancy` and carry the
crowd as counts: `crowd.at` (members at rest by place) and `crowd.travelling`.

## Ledger detail

Every event exists in the run, and rules, generators and probes see every
one, with the same id, whatever is recorded. Each event goes to one stream,
chosen when its trip sets out and the same in every setting:

- `world`: everything that is not a crowd member's travel, and every
  **recorded** crowd trip, whole (lookup, departure, boardings, arrival, goal
  outcome).
- `cohort:<id>`: every other crowd trip of that cohort.

A crowd trip is recorded when, as it sets out:

- it rides a vehicle, which it shares with others (its capacity, its stops);
- it starts, ends or passes inside an observer zone under `foot_detail: adaptive`
  (or walks anywhere under `foot_detail: full` when a named person moves);
- its origin or destination is a place where a named person is, or is
  travelling to or from; or
- any of its events could match an `event:` atom of a rule, generator or
  probe, its goal outcomes included at every place the member's goals can
  name.

A member's goal outcome with no trip under way (met where it stands, or
missed at home) is judged on its own place. An atom that names a member event
kind with no `actor`, `target` or `scope` records every crowd trip; validation
warns about it.

Each stream numbers its own events from 1: `world` keeps
`simfile:<run>:<seq>`, others are `simfile:<run>:<stream>:<seq>`.
`navigation.trip_detail` (or `--trip-detail`, or `tripDetail` in the
browser) decides what is written:

- `crowd` (default): `world` is written and cohort streams are withheld. The
  crowd shows as counts.
- `everyone`: every stream is written.

So the `world` stream is byte-identical under both, a withheld stream is
absent as a whole, never gapped, and nothing written cites it. The run
manifest declares each withheld stream with its last seq, the sha256 of its
canonical JSONL and the recipe to recompute it: the engine version and a
digest of its build, the source and map digests, seed, ticks and acts digest,
and the command, which writes the recompute to its own directory.
`simfile verify-streams <run> <recompute>` then checks each withheld stream's
last seq and digest, and that the recompute's `world` stream is the run's
ledger line for line.

**Observer-driven crowd detail.** With `navigation.foot_spacing` under the
default `foot_detail: adaptive`, cohort members run at full physical detail
(spacing, queues, platform placement and door clearance) only within
`navigation.detail_radius` (default `30 * foot_spacing`) of a named actor or a
place measured by a rule, generator, probe, marker or granted sense. Away from
observers, cohort members stay coarse: they keep their trips, timings, vehicle
capacity and counts while passing through each other and skipping spacing work.
See [interest management](/reference/navigation#interest-management).

## Linked groups

Top-level `groups` links named actors (`members`, optional `leader`,
`cohesion`, `split`: `never` | `on_capacity` | `on_wait`, `rejoin`:
`at_destination` | `next_node` | `manual`). Cohorts can partition members into
linked parties with `group_size` (fixed integer `>= 2` or `{uniform: [min, max]}`)
plus optional `cohesion`, `split`, and `rejoin`. Linked members depart together
at the slowest pace, hold within `cohesion` metres or split and rejoin by rule
(emitting `group.split` and `group.rejoined`), and count the full party against
service `capacity`. External agents can pass `group: "together" | "split" |
"rejoin"` on `affordance:go`. See `specs/MOVEMENT_PROFILES.md`.
