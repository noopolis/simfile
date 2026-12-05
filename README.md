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

Anything in a world can sense and act. The world's `grants` give each participant its senses and affordances, so it sees only what its senses give it: an observer program (ants, cells, flocks or evolved circuits written in Observerfile), a mechanical body, or a [Spawnfile](https://spawnfile.com) team of AI agents, whose decisions are recorded with the run, not repeated.

## Try it

Node.js 22.19 or later. No Spawnfile, Docker, GPU or credentials needed:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js run examples/tram-street/Simfile --local --ticks 80 --out runs/tram-street
node dist/cli/index.js view runs/tram-street
```

[`examples/tram-street`](examples/tram-street/README.md) is a small street in pure YAML: eight residents, a tram line with four stops and a market. Some walk, three ride the tram, and a seeded `bustle` variable decides when the market fills. `view` prints the address of the replay console; open it in a browser.

The street is a map of named points in metres (`[x, z]`) and the ways between them, and everything that moves refers to points by name:

```yaml
map:
  points:
    oak-1: [25, 12]
    oak-lane: [30, 12]
    oak-corner: [30, 27]
    west-platform: [6, 29]
    # ...
  ways:
    - oak-1 - oak-lane - oak-corner                       # "-" is two-way
    - west-platform > market-platform-east > east-platform # ">" is one-way
    # ...

services:
  line-1:
    mode: tram
    stops:
      - { id: west, at: west-platform, dwell_ticks: 2, travel_ticks: 3 }
      # ...

routes:
  oak-market: { from: oak, to: market, travel_ticks: 9, walk: { from: oak-1, to: stall-1 } }
```

A walk names its ends and takes the shortest way between them. Simfile derives the tram's course along its track and lowers the map to the navigation network the engine runs. A large or generated map can live in its own GeoJSON file instead: `map: ./street.geojson`. See [maps](https://simfile.org/reference/navigation/#maps).

Run it again and the ledger is byte for byte the same. Add `--seed another-seed` and the market fills at a different tick. The same file runs live on [simfile.org](https://simfile.org), in the browser, through `simfile/browser`.

## What you get

- **One file per world:** clock, variables, generators, rules, places, routes, services, crowds, markers and probes.
- **Exact repeats:** the same seed gives the same mechanics, event for event.
- **Recorded causes:** every event carries the ids of the events that caused it.
- **Measurement from outside:** probes score a run; `simfile observe` rebuilds causal chains from a sealed run.
- **Movement:** walkers keep their distance, trams and buses keep timetables, closures force detours.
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
