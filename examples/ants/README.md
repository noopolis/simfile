# Ants

A colony of desert ants forages from one nest, in one pure-YAML file. Sixty
workers start in the nest. Each holds four goals a day: be at a food source,
gather there a while, be back in the nest and rest, then go out once more and
come home. Nobody tells a worker when to leave; its `goal_seeker` policy
leaves when its own estimate says. Three sources lie along the trails, a seed
patch, a fallen fig and a dead beetle, and each trip's source is drawn per
worker per day, seeds most often. Every arrival home is a load brought in.

The example uses only the general language: `places` for the nest and the
food, a `map` of trails, one `cohorts` entry with goals and a drawn walking
speed, an `access` set for what every worker may sense and do, a `variables`
counter and a `rules` entry. It is pure YAML with no `dynamics` module, so the
same file runs in a web page through `simfile/browser`.

## Run it

From a clean clone, with Node.js 22.19 or later:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js validate examples/ants/Simfile
node dist/cli/index.js run examples/ants/Simfile --local --ticks 600 --out runs/ants
node dist/cli/index.js view runs/ants
```

`node dist/cli/index.js view examples` lists it beside the other examples.

## What the language does not say yet

Foraging here is trips and nothing more. The file is honest about what it
cannot express:

- Food is not a quantity. A source never runs out and a worker carries
  nothing; a load is only an arrival home.
- A rule fires at most once a tick, so `stores` counts the ticks food came
  home, not the loads.
- A worker cannot sense food, trails or nest-mates. Where it goes is a fixed
  weighted draw per day, never a choice made from what it finds, so there is
  no recruitment and no pheromone trail.
- Goals do not repeat within a day: each trip is written out, two a day here.
- `walk_speed` stays between 0.3 and 3 metres per second, so the colony is of
  fast desert ants on trails a few tens of metres long.
