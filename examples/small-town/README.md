# Small town

A small town in one file: four rows of homes, a library, a works, a cafe, a
market square and a park, on a few streets with one running on a diagonal.
Two trams run one way round a ring line with six stops that circles the whole
town. Ten residents start the day: some walk to the market, the works, the
cafe or the park; three walk to a stop, wait, ride a tram and walk on. A
seeded `bustle` variable decides when the market fills, so a different seed
changes when that happens.

The town is a map file beside the Simfile, `map: ./town.geojson`: GeoJSON in
local metres, with named Points for doors, stalls, benches, waiting spots and
platforms, and LineStrings for the ways between them. The streets are two-way;
the tram ring is one way (`"oneway": true`), with enough points on each corner
to curve. Ways may carry a `name`; the maps on simfile.org print it along the
street. Places stand at points (`market` at `stall-1`), and walks need no
route: each takes the shortest way from where the walker stands to where it
is going, at `movement.walk_speed` or the walker's own speed under `actors`.
Only the three tram rides are routes. Each tram stop names its platform;
Simfile derives the tram's course along the track, curves included. The
[movement reference](https://simfile.org/reference/navigation/#walks-without-routes)
has the rules.

The world is pure YAML with no `dynamics` module, so the same file runs in a
web page through `simfile/browser`. It is the live world on
[simfile.org](https://simfile.org).

Four residents commute from goals, not rules: each holds a place and a time
(`hal` at the works by 00:02) and its `goal-seeker` policy leaves when its
estimate says, preferring the tram. The goals end `goal.met` or
`goal.late` in the ledger. The rest of the town moves by rules.

## Run it

From a clean clone, with Node.js 22.19 or later:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js validate examples/small-town/Simfile
node dist/cli/index.js run examples/small-town/Simfile --local --ticks 80 --out runs/small-town
node dist/cli/index.js view runs/small-town
```

`run` writes the ledger, telemetry and `report.json` to `runs/small-town`.
The report holds the `market-fills` probe and the event that satisfied it.
Run it twice and the ledger is the same. Add `--seed another-seed` and the
market fills at a different tick.

## What to look at

- Every `presence.left` event names its cause: the `rule.fired` event of a
  rule move, or the tick's `clock.sync` for a commuter whose policy decided.
- `service.boarded` and `service.alighted` show who rode a tram, and where.
- Walkers keep 0.65 m apart (`foot_spacing`), so a crowd at a corner waits.
- The maps draw each building's floor plan from its name and footprint: rooms
  for a home, reading room and shelves for the library, stalls for the market.
  That is presentation only; the Simfile declares no rooms.
