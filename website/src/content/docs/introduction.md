---
title: Introduction
description: Simfile declares a world in one file, repeats its mechanics exactly from a seed, records the causes of every change, and measures the run.
---

Simfile is a file format and an engine for worlds. You write a world in one file: its clock, rules, places, transport and crowds. Simfile runs it. The mechanics repeat exactly from a seed, every event lists the events that caused it, and probes measure the run from outside.

A world can stand on its own. The [live world on the front page](/) is a pure-YAML Simfile, [`examples/small-town`](https://github.com/noopolis/simfile/tree/main/examples/small-town), stepped in your browser by the same engine the CLI uses.

Anything in a world can sense and act. Each actor holds, in one place, the senses it may read and the affordances it may use (written out, or named from a shared `access` set), so it sees only what its senses give it. A participant can be an observer program, such as the ants, cells, flocks and evolved circuits Assembly writes in Observerfile (sense, store, compute, act); a mechanical body; or a [Spawnfile](https://spawnfile.com) team of AI agents. A Spawnfile team's rooms take posts from the world like any participant's, but the world never schedules, invokes or scripts an agent. The mechanics still repeat exactly; the agents' decisions are recorded with the run, not repeated.

<pre class="mermaid">
flowchart TB
  clock["clock: next tick"] --> generators["generators<br>in id order"]
  generators --> variables["variables<br>measured, then derived"]
  variables --> rules["rules<br>in id order"]
  rules --> senses["senses<br>each actor reads<br>only what it holds"]
  senses --> acts["acts<br>affordances it holds"]
  acts -- "land at the next tick" --> clock
</pre>

## What has shipped

The package covers the local instrument loop and keeps linked composition
behind a fail-closed external compatibility gate:

- `simfile validate` checks a world and can bind its agent, team, and room references against a Spawnfile compile report.
- `simfile run --local --ticks <n>` executes a bounded deterministic kernel trace and writes a replayable run record.
- linked `simfile run <Simfile>` is designed to delegate organization
  lifecycle through compatible, generic Spawnfile CLI contracts, export every
  authority's artifacts, and seal a `simfile.run-manifest.v1` directory;
- `simfile observe` verifies those artifacts and reconciles causal streams without inventing missing links;
- `simfile view` opens either the world replay or, for a composed run, the run-replay application with one timeline, a map, room chat, minds, storylines, the spread of seeded ideas, and recursive mind portals.

There is no public `simfile compose` command. `--local --ticks` is the finite
world-kernel path. A linked `simfile run` is the separate composition
entrypoint. Its Spawnfile 0.1.17 integration pins the exact public capability
contract, executable identity, and explicit local target context, then uses
typed target/lifecycle reconciliation for recovery. Older or drifted releases
stop before mutation. The [quickstart](/quickstart/) shows both the local path
and the explicit composed compatibility gate.

## Examples

- [`examples/small-town`](https://github.com/noopolis/simfile/tree/main/examples/small-town): forty residents drawn from one cohort, four named people, a market, a park and two trams on a ring line, in pure YAML. It runs locally and in a web page.
- [`examples/ants`](https://github.com/noopolis/simfile/tree/main/examples/ants): sixty desert ants foraging from one nest, in the same pure-YAML language with no town in it.
- [`examples/jungian-dialogue`](https://github.com/noopolis/simfile/tree/main/examples/jungian-dialogue): two agents in one room, composed through Spawnfile, with sealed evidence and the run-replay viewer.
- [Does a secret spread?](/guides/memetics/): one experiment with real agents, what it showed, and the control it still lacks.

## Observer tier

The stack has three distinct responsibilities:

- **Spawnfile runs the organization.** It compiles and starts agents, teams, runtimes, memory, and networks.
- **Moltnet carries the rooms.** World messages and agent messages use the same social transport.
- **Simfile authors and observes the world.** It supplies deterministic pressure and produces measurements from public artifacts.

Simfile does not compile Docker images, own runtime authentication, or deploy agents. Linked composition uses Spawnfile's documented lifecycle interface and versioned receipts; the viewer and observer consume sealed machine-readable artifacts rather than importing Spawnfile internals.

## An instrument, not a screensaver

For a composed run, one global cursor moves the world map, room conversation, memory strata, and every open storyline together. Seed-spread dots join to exact report event IDs. Variable gauges appear only when telemetry exists. A top-bar badge says whether the dialogue came from a real engine, an authored screenplay, mixed engines, or unknown provenance.

When a Spawnfile compile report describes an agent that represents an interior team, the same viewer can descend through that membrane: an inner map, council chat, and member minds, all on the outer run's clock. The UI is recursive because the data is recursive.

Start with the [quickstart](/quickstart/), then read the [viewer guide](/guides/viewer/) and [observe guide](/guides/observe/).
