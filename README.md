# Simfile

> Deterministic simulation worlds for societies of agents. Seed an idea, run the world, and watch it move through minds.

<p align="center">
  <a href="https://www.npmjs.com/package/simfile"><img src="https://img.shields.io/npm/v/simfile?style=flat-square&color=7c5cff&label=npm" alt="npm"></a>
  <a href="https://www.npmjs.com/package/simfile"><img src="https://img.shields.io/npm/dm/simfile?style=flat-square&color=7c5cff" alt="downloads"></a>
  <a href="#try-it"><img src="https://img.shields.io/node/v/simfile?style=flat-square&color=7c5cff" alt="node"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/simfile?style=flat-square&color=7c5cff" alt="MIT"></a>
  <a href="https://simfile.org"><img src="https://img.shields.io/website?url=https%3A%2F%2Fsimfile.org&style=flat-square&label=simfile.org&color=7c5cff" alt="website"></a>
</p>

Spawnfile declares *who* runs: agents, teams, rooms and memory. **Simfile declares the *world* around them**: a clock, variables, generators, rules, places, routes and probes. Then it runs that world and lets you watch.

Seed a secret into one agent's memory and watch it spread through the society, tick by tick. Every message, wake, memory write and variable change is a ledger event, so the viewer scrubs the whole run backward and forward, and everything on screen traces to a record.

## Try it

Node.js 22.19 or later. No Spawnfile, Docker, GPU or credentials needed:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run example:local
```

This runs the mechanics of [`examples/jungian-dialogue`](examples/jungian-dialogue/README.md) locally and prints a `runs/example-local-...` directory. Open it in the viewer:

```bash
node dist/cli/index.js view runs/example-local-...
```

To see the agents themselves talk, link a Spawnfile organization: see [Spawnfile integration](https://simfile.org/guides/spawnfile-integration/).

## Commands

```bash
simfile validate ./Simfile                 # check a world
simfile run ./Simfile --local --ticks 200  # run its mechanics on their own
simfile run ./Simfile --view               # run it with its linked organization
simfile view runs/<id>                     # replay a sealed run
simfile observe runs/<id>                  # rebuild causal chains and measure spread
```

## What you get

- **One timeline:** the map, the room chat and every agent's memory move together off a single cursor.
- **Spread you can measure:** reach, latency and fidelity of a seeded idea, derived from the sealed run.
- **Minds you can open:** an agent that is itself an organization opens into its own inner room.
- **A physical world:** places, routes, buses and trams, parking and crowds of walkers that keep their space.
- **A browser engine:** `simfile/browser` steps the same world one tick at a time inside a web page.
- **Honest records:** a run says whether its dialogue came from real engines or a scripted screenplay.

## The world

| Key | What it is |
|---|---|
| **clock** | ticks, phases and simulated time |
| **variables** | scoped state with ranges |
| **generators** | deterministic or random drivers that move variables |
| **rules** | `when` conditions that cause effects |
| **places, routes, navigation** | where actors are and how they move |
| **markers, probes** | what to look for and how to score a run |

The schema stays genre-neutral: domain ideas live in examples and fixtures, never in keys. Simfile only observes. It never compiles, deploys or wakes agents; that is [Spawnfile](https://spawnfile.com)'s job, over [Moltnet](https://moltnet.dev) rooms.

## Learn more

| I want to... | Read |
|---|---|
| Write a Simfile | [Schema](https://simfile.org/reference/simfile/) · [Movement and navigation](https://simfile.org/reference/navigation/) |
| Use the CLI | [CLI reference](https://simfile.org/reference/cli/) |
| Run a world in a web page | [Browser runtime](https://simfile.org/reference/browser/) |
| Replay and inspect runs | [Viewer](https://simfile.org/guides/viewer/) · [Observe](https://simfile.org/guides/observe/) |
| Link a Spawnfile organization | [Spawnfile integration](https://simfile.org/guides/spawnfile-integration/) |
| Understand the design | [`docs/`](docs/) |
| Contribute | [Contributing](CONTRIBUTING.md) |

## Part of Noopolis

Simfile works standalone. In the wider [Noopolis](https://github.com/noopolis) stack, Spawnfile declares and deploys teams, Daimon runs individual agents, Mneme gives them memory and Moltnet carries their messages. Simfile is the world they live in.

## License

[MIT](LICENSE)

---

**[simfile.org](https://simfile.org)** · **[Contributing](CONTRIBUTING.md)**
