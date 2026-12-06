# Simfile

> Declare a world. Measure what happens.

<p align="center">
  <a href="https://www.npmjs.com/package/simfile"><img src="https://img.shields.io/npm/v/simfile?style=flat-square&color=7c5cff&label=npm" alt="npm"></a>
  <a href="https://github.com/noopolis/simfile/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/noopolis/simfile/test.yml?branch=main&style=flat-square&color=7c5cff&label=ci" alt="CI"></a>
  <a href="#try-it"><img src="https://img.shields.io/node/v/simfile?style=flat-square&color=7c5cff" alt="node"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/simfile?style=flat-square&color=7c5cff" alt="MIT"></a>
  <a href="https://simfile.org"><img src="https://img.shields.io/website?url=https%3A%2F%2Fsimfile.org&style=flat-square&label=simfile.org&color=7c5cff" alt="website"></a>
</p>

Write a world in one file: its clock, rules, places, transport and crowds. Simfile runs it. The mechanics repeat exactly from a seed, every event lists the events that caused it, and probes measure the run from outside.

Anything in a world can sense and act. Each actor holds its senses and affordances in one place, so it sees only what its senses give it: an observer program (ants, cells, flocks or evolved circuits written in Observerfile), a mechanical body, or a [Spawnfile](https://spawnfile.com) team of AI agents, whose decisions are recorded with the run, not repeated.

## Try it

Node.js 22.19 or later. No Spawnfile, Docker, GPU or credentials needed:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js run examples/small-town/Simfile --local --ticks 80 --out runs/small-town
node dist/cli/index.js view runs/small-town
```

[`examples/small-town`](examples/small-town/README.md) is a small town in pure YAML: forty residents drawn from one cohort and four named people, four rows of homes, a library, a works, a cafe, a market square and a park, with two trams running one way round a ring line of six stops. Some walk, some ride the tram, and a seeded `bustle` variable decides when the market fills. `view` prints the address of the replay console; open it in a browser.

The town is a map of named points in metres (`[x, z]`) and the ways between them, kept in a GeoJSON file beside the Simfile, and everything that moves refers to points by name:

```yaml
map: ./town.geojson     # points such as oak-1 and library-platform, and the ways between them

services:
  ring:
    mode: tram
    stops:
      - { id: library, at: library-platform, dwell_ticks: 1, travel_ticks: 2 }
      # ...

places:
  market: { label: Market, kind: square, at: stall-1 }

movement: { walk_speed: 1.55 }   # metres per second
```

A walk needs no route: it takes the shortest way from where a walker stands to the place's point, at the walker's speed. Simfile derives the tram's course along its track, curves included, and lowers the map to the navigation network the engine runs. A small map can also be written inline. See [maps](https://simfile.org/reference/navigation/#maps).

[`examples/ants`](examples/ants/README.md) is the same language with no town in it: sixty desert ants forage from one nest, each holding goals (a food source, then home) and leaving by its own estimate.

Run it again and the ledger is byte for byte the same. Add `--seed another-seed` and the market fills at a different tick. The same file runs live on [simfile.org](https://simfile.org), in the browser, through `simfile/browser`.

## What you get

- **One file per world:** clock, variables, generators, rules, places, routes, services, crowds, markers and probes.
- **Exact repeats:** the same seed gives the same mechanics, event for event.
- **Recorded causes:** every event carries the ids of the events that caused it.
- **Measurement from outside:** probes score a run; `simfile observe` rebuilds causal chains from a sealed run.
- **Movement:** walkers keep their distance, trams and buses keep timetables, closures force detours.
- **Goals:** actors hold a place and a time and decide when to leave, by built-in policy or as agents, with the same senses and acts.
- **One permission place:** every sense and affordance is written on an actor or a cohort, or in a named `access` set it shares.
- **A replay console:** `simfile view` scrubs a run backward and forward, map, events and variables together.
- **A browser engine:** `simfile/browser` steps the same world one tick at a time in a web page.

## Add an AI agent team

[Spawnfile](https://spawnfile.com) declares the team and runs it; [Moltnet](https://moltnet.dev) carries its rooms. Point the Simfile at the team with `spawnfile: ./org/Spawnfile` and run it linked:

```bash
simfile run ./Simfile --view
```

Simfile hands the team's lifecycle to Spawnfile's public CLI and seals one run directory with both sides' records. The world can post into rooms like any participant, but it never schedules, invokes or scripts an agent. [`examples/jungian-dialogue`](examples/jungian-dialogue/README.md) is a complete linked project; [Spawnfile integration](https://simfile.org/guides/spawnfile-integration/) covers the setup.

## Custom physics

When YAML rules are not enough, a world can load a deterministic physics module:

```yaml
dynamics:
  module: ./world/provider.mjs
  config: { gravity: 9.81 }
```

A `dynamics` module is trusted local Node code. It runs with `simfile run --local` and linked runs, never in the browser: `simfile/browser` refuses any Simfile that declares one.

## Versions

Files declare `simfile_version: "0.2"`. Simfile still reads `"0.1"` files and runs trace worlds to the same bytes (dynamics worlds seal the installed package's type surface into their provider build receipt); `simfile migrate ./Simfile` rewrites one as 0.2, and `--check` fails in CI while a file still needs it. [CHANGELOG.md](CHANGELOG.md) lists what each version holds.

## Learn more

| I want to... | Read |
|---|---|
| Understand the idea | [Introduction](https://simfile.org/introduction/) |
| Write a Simfile | [Schema](https://simfile.org/reference/simfile/) · [Movement and navigation](https://simfile.org/reference/navigation/) |
| Use the CLI | [CLI reference](https://simfile.org/reference/cli/) |
| Run a world in a web page | [Browser runtime](https://simfile.org/reference/browser/) |
| Replay and measure runs | [Viewer](https://simfile.org/guides/viewer/) · [Observe](https://simfile.org/guides/observe/) |
| See an experiment with real agents | [Does a secret spread?](https://simfile.org/guides/memetics/) |
| Contribute | [Contributing](CONTRIBUTING.md) |

## Part of Noopolis

Simfile works standalone. In the wider [Noopolis](https://github.com/noopolis) stack, [Spawnfile](https://spawnfile.com) declares who runs, [Moltnet](https://moltnet.dev) carries their messages, and Simfile is the world they live in. Daimon runs individual agents and Mneme gives them memory; Simfile only observes them.

## License

[MIT](LICENSE)

---

**[simfile.org](https://simfile.org)** · **[Quickstart](https://simfile.org/quickstart/)** · **[Contributing](CONTRIBUTING.md)**
