---
title: Browser Runtime
description: Step a Simfile one tick at a time in the browser with simfile/browser.
---

`simfile/browser` steps a Simfile one tick at a time inside a browser, over the same engine `simfile run --local` uses. It is meant for small authored or seeded scenarios in a live editor.

```ts
import { createBrowserWorld } from "simfile/browser";

const world = createBrowserWorld(simfileYaml, { runId: "preview", ticks: 48 });
while (!world.done) {
  const { sample, events, actResults } = world.step([
    { at_tick: world.tick, act_id: crypto.randomUUID(), action: "variable:set",
      variable: "signal", value: 4, actor: "ada", principal_id: "agent:ada" },
  ]);
}
const markerEvents = world.finish();
```

- `createBrowserWorld(source, { runId, seed?, ticks, files?, tripDetail? })` parses and validates the YAML with the native schema and returns a fresh session. `seed` defaults to the Simfile's `clock.seed`. Nothing carries over between sessions.
- A Simfile with `map: ./street.geojson` needs the map's text in `files`, keyed by the reference exactly as written: `files: { "./street.geojson": text }`. Without it the call throws `map file ./street.geojson was not provided; pass its text in files["./street.geojson"]`. Only a map file is read from `files`.
- `observe(actor, sense, since?, input?)` reads one granted sense of an actor with [goals](/reference/goals#senses), as its policy or its agent reads it; an ungranted sense is refused `not_granted`. A [route planner](/reference/goals#route-planners) sense given a query `input` answers it; a malformed query is refused `invalid_input`.
- `step(acts?)` advances exactly one tick and returns that tick's `sample` (clock, phase, variables, occupancy, transit), its native `events`, and one `actResults` entry per act submitted in that call.
- In a world with [cohorts](/reference/goals#cohorts), `step` hands back what the run's `trip_detail` records, exactly what `simfile run` writes: under `crowd` (the default) the events and transit of withheld crowd trips are left out, and `sample.crowd` counts members at rest by place (`at`) and on the way (`travelling`). Pass `tripDetail: "everyone"` for every event. Rules and probes see every event either way.
- Acts go through the native `world.act` rules: `duplicate`, `run_closed`, `unknown_variable`, `unknown_place`, `unknown_route`, `invalid_input`, `not_authorized`, `not_finite`, `out_of_range`, and, at the act's tick, `already_travelling`, `already_there`, `unknown_mode` and `no_way`. An agent actor's [`affordance:go`](/reference/goals#the-go-act) act is one of them. A go citing a planner `lookup` is checked at its tick: one that is not the agent's own or does not describe the go is refused `lookup_mismatch`; one whose snapshot the world no longer holds still moves, and its result carries `warning: "lookup_expired"`. An `act_id` stays a duplicate for the whole session, on any tick, whatever its first outcome was. An act for a later tick is queued and applied on that tick; an act for a tick already stepped is `run_closed`. A malformed act throws and leaves the session untouched.
- `scheduleNavigation([{ tick, section, closed }])` replaces a section change at an unstepped tick and returns the sorted sections that will be closed at the next tick. An empty array reads that projection while paused. The clock records actual changes as `navigation.closed` or `navigation.opened`. Samples report `closedSections` and bodies can report `navigation` as `detour` or `blocked`.
- `finish()` returns the run's `marker.seen` events once every tick is stepped. Markers are scanned over the whole run, so they are not part of any single step.
- Stepping every tick and then calling `finish()` yields the same events, samples, and act results as `runSimfileTrace` for the same source, run id, seed, ticks, and act submission order.

Limits of this entry point:

- Trace mechanics only: clock and phases, variables, generators, derived variables, rules, places, routes, presence, transit, actors and goals, route planners, markers, and queued acts. A Simfile that declares `dynamics` is refused. A dynamics provider is trusted local Node code and is never loaded or bundled for the browser.
- No file reads (a map file comes in through `files`), network, ledger, run records, viewer artifacts, Spawnfile or Moltnet composition, world server, or probes report. Use the CLI for those.
- Precision is the native default of 6 decimals. Source is capped at 1,048,576 UTF-16 code units and a run at 100,000 ticks. A map file does not count toward the source cap; it has its own cap of 16,777,216 code units.
- The session keeps no timer. The caller decides when to call `step`.
- The package ships ES modules, not a prebuilt bundle. Your bundler resolves `yaml` and `zod`, the only two runtime dependencies this entry reaches.
