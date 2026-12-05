---
title: Actors and Goals
description: Actors that hold goals, the goal_seeker policy, senses, notices and the go act.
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
actors:
  hal:
    policy: commuter
    walk_speed: 1.3
    grants:
      senses: [sense:agenda, sense:here]
      affordances: [affordance:go]
    goals:
      - at: works
        by: "09:00"
        late: 5m
        stay: 8h
      - at: home
        not_before: "17:00"
presence:
  hal: home
```

An actor with goals needs a `policy` and a place in `presence` to start
from. Its walks come from the map at its `walk_speed`
([walks without routes](/reference/navigation#walks-without-routes)); its rides
and other declared routes stay available as routes.

## Actors

`actors` maps an actor id to:

| Key | Value |
| --- | --- |
| `walk_speed` | Its own walking speed in metres per second, 0.3 to 3. |
| `policy` | A policy id from `policies`, or `agent` for an external agent. |
| `grants` | `senses` (`sense:agenda`, `sense:here`) and `affordances` (`affordance:go`) it holds. |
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

## The goal_seeker policy

`policies` maps a policy id to a built-in policy. The one kind is
`goal_seeker`, with a closed parameter set:

| Key | Value |
| --- | --- |
| `estimate` | `habit` (the only estimate until route planners arrive). |
| `margin` | Extra time it leaves ahead: a duration, or drawn per trip with `uniform: [a, b]`, `normal: [mean, deviation]` or `exponential: mean`. Default `0s`. |
| `learn` | How far one trip moves a habit, 0 to 1. Default `0.5`. |
| `modes` | A preference per mode, such as `{tram: 2, walk: 1}`; unlisted modes count 1 and `0` never. Each must be a mode of this world (`walk`, or a service's or route's `mode`), and not every mode may be `0`. |

It works toward the open or coming goal with the earliest deadline that is
somewhere else. For each way the map offers (declared routes in id order,
then the derived walk, way id `walk`) its estimate is its habit for that way,
or the way's free-flow time at first. It picks the way whose estimate divided by
its mode preference is least, so a preferred tram can beat a quicker walk.
It leaves when now is at least `by - estimate - margin`, never before the
goal opens, and never more than `early` ahead. On arrival its habit moves
toward the trip's real time: `habit + learn * (actual - habit)`. It goes by
the way id it chose, so it travels that way and learns under it. If the
world refuses its act, it is asked again at once and tries another way.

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
| `sense:agenda` | The actor's goal instances of yesterday, today and tomorrow: `goal`, `day`, `at`, `opens`, `by`, `early`, `late`, `give_up` and `state` (`upcoming`, `open`, `met`, `late`, `missed`). |
| `sense:here` | `{place}`, or `{travelling: {from, to, progress, hold}}` where `hold` is `crowded`, `blocked`, `awaiting_place`, `awaiting_entry` or `waiting` for a vehicle. |

## Notices

A notice is a change in a granted sense, found by comparing two readings:
`goal.added`, `goal.opened`, `goal.met`, `goal.late`, `goal.missed`,
`here.left`, `here.arrived`, `here.held` and `here.moving`. Progress along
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
Its input is `{to, route?, mode?}` and nothing else. `route` is a way id: a
declared route's id, or `walk` for the walk derived from the map (so, in a world with
policies, no route may be called `walk`). Without it, `mode` takes the first way of that
mode, else the first way the map offers. A policy returns it; an agent sends
it. `through` and `lookup` are reserved for later and refused until then.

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
`unknown_route` (a route that does not reach the place). Refused at its
tick, with no event: `already_travelling`, `already_there`, `unknown_mode`
and `no_way`. Simfile never wakes an agent and has no fallback for one: a
silent agent stays where it is and its goal ends `goal.missed`.

An agent reads its senses through the session's `observe(actor, sense, since?)`,
in the browser as `world.observe(actor, sense, since?)`. A sense it is not
granted is refused `not_granted`.

Validation also warns of an agent with goals but no `affordance:go`, and of
a goal with no declared route or derived walk to its place.
