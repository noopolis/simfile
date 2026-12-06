# Foot Traffic Interest Management

Status: implemented in `src/runtime/foot-interest.ts` and `src/runtime/foot-traffic.ts`.

Pedestrian movement costs most where nobody is near anybody. A walker alone on a
street still reserved its swept body in 48 slices per tick and queried every
reservation around it. Interest management, the "area of interest" technique
MMO servers use, does collision work only where bodies can meet. It changes
movement detail only. Schedules, decisions, routes, timing, arrivals and the
recorded run stay the same.

## Two levels of detail

- **Full.** A walker takes the full physical step. It reserves its sweeps,
  checks other bodies, junction and passage claims, and the bend ahead of
  leaders. It can also steer, step aside, back off and wait. This is the engine
  as it was.
- **Coarse.** A walker takes the same 48 slice steps along its route on its
  schedule, but in an empty world. Nothing blocks it, nothing is indexed and
  no claims are checked. Its knots, trail, sub-tick progress, heading and body
  size come from the same code as in full detail.

The level is chosen per walker per tick, at the start of the tick, after jams are
resolved.

## Promotion and demotion

Each walker gets an interest region: a box around everywhere it could stand or
reserve space during the tick.

- A full walker's region covers two ticks of walking each way along its course,
  on every passing lane, plus where it stands and any spot it is yielding to.
  Steering can move a blocked walker two steps per slice, and a retreat backs
  one step per slice.
- A coarse walker's region covers one tick of walking ahead.
- Each region is padded by 3 largest body widths, plus a walkable-spot height
  margin. A yielder stays within 2.5 widths of its course, a leader reserves at
  most 1.8 widths of its next bend, and contact needs one width. So bodies in
  two separate padded regions can never touch.

A walker is in full detail when any of these holds:

1. It is in a fixed interest zone:
   - waiting to enter (no physical position yet);
   - within one tick of leaving its start or reaching its destination (doors,
     stops, standing spots);
   - stopped short by a closure;
   - holding or about to cross a junction or single-file passage claim (gates);
   - yielding in a jam.
2. Its region overlaps a resting body: a resident, a rider waiting at a stop, a
   parked party.
3. Its region overlaps another walker's region. Promotion uses the larger full
   region and is repeated until nothing changes. The result is the smallest
   full set that satisfies these rules, whatever the walkers' order.

Demotion is the same test. As soon as no zone and no other region touches a
walker at the start of a tick, it goes coarse. Regions are recomputed every tick
from the walkers' own state, with no hysteresis. Each region covers a whole
tick of travel, so encounters are found before the tick in which they could
happen.

A body that joins mid-tick, such as a rider stepping off a vehicle, cannot be
known when levels are chosen. Walkers stepped earlier in a tick never yield to
it, at either level. So on such a join, every coarse walker whose region meets
the newcomer's region replays its tick against the real reservations. This uses
its saved start state, so the newcomer sees exactly what it would have seen at
full detail.

## Why the run does not change

Bodies inside two disjoint padded regions never touch, and a coarse walker uses
no claims. So during the tick a coarse walker meets nothing in full detail
either. Its full-detail step would take the unobstructed branch every slice,
which is the step it takes in the empty world. By induction over slices, every
full walker sees the same reservations in both modes.

Coarse walkers also skip the free-path check, which has no side effect when
nothing is in the way. The proof is exact equality, not a tolerance. A run at
adaptive detail has the same samples, trails, events and arrivals as the run at
full detail, bit for bit.

The level depends only on the world state at the start of the tick. That state
comes from the seed. A viewer's camera, zoom, frame rate or replay speed never
enters, so a run is the same however and whether it is watched.

## What authors can tune

The schema impact is two optional, genre-neutral keys under `navigation`. Both
require `foot_spacing`.

- `foot_detail`: `adaptive` (default) or `full`. `full` always does the full
  physical step. Use it for comparison and diagnosis. It produces the same run,
  only slower.
- `foot_interest`: extra metres added to every interest region's padding
  (default `0`). A safety margin for authors who want it. It does not change
  the run, only how often walkers are simulated in full.

Walkway width and passing lanes (`lanes` and `width` on a navigation link)
are described in the [movement and navigation reference](https://simfile.org/reference/navigation/#walkway-lanes).

## Evidence

- `foot-interest.test.ts`:
  - A dense town (errands crossing corners, riders queueing at three stops,
    single-file passages, one walker in ten joining mid-tick) moves every walker
    identically at both levels, tick by tick.
  - Most walker-ticks are coarse there, and mid-tick joins trigger replays.
  - The same seed reproduces the same motion.
  - A full Simfile run through the native engine records the same samples and
    events at both levels.
- The foot traffic, jam, places and journey fixtures run each Simfile at both
  levels and require the same trace (`foot-detail.test-helper.ts`).
- `foot-interest-scale.test.ts` (opt-in, `SIMFILE_FOOT_SCALE=...`) measures step
  time on a 6 km street grid at full and adaptive detail. It requires identical
  motion digests.

## Next phase: populations described by rules

Interest management makes a large moving population cheap. A Simfile still
lists every actor, presence entry and per-actor course, so the file size, and
the 1 MB cap of browser-delivered worlds, limits the population before step
time does. Describing a population by rules needs:

- **Cohorts.** A declared group with a count, a seed stream and generators for
  homes, workplaces and schedules, instead of one presence entry per person.
  Actor ids are derived deterministically (`cohort.index`). Built as
  `cohorts`; see `docs/GOALS_AND_TRIPS.md` "Built (slice 5)".
- **Generated courses.** Routes chosen on the navigation graph at run time
  (shortest path to a sampled destination), instead of `by_agent` courses
  written into the file.
- **Sampled schedules.** Departure times drawn from per-cohort distributions
  through the existing seeded draw generators, so the same seed yields the same
  day.
- **Named individuals stay explicit.** Agents with stories or cognition keep
  their own entries. Cohorts fill the city around them.
- **Stable addressing.** Viewer and event payloads reference generated actors by
  derived id, so traces stay replayable and diffable.
- **Lazy materialization.** A cohort member's state exists only from its first
  departure. Members at home cost nothing, and the interest regions already keep
  the moving ones cheap.
