# Tram street

A small street in one file: seven places, one tram line with four stops, and
eight residents. Some walk to the market or to work; three walk to a stop,
wait, ride the tram and walk on. A seeded `bustle` variable decides when the
market fills, so a different seed changes when that happens.

The street is a map file beside the Simfile, `map: ./street.geojson`: GeoJSON
in local metres, with named Points for doors, corners and platforms and
LineStrings for the ways between them, two-way sidewalks and a one-way
(`"oneway": true`) tram loop. Ways may carry a `name`; the maps on simfile.org
print it along the street. A walk
names where it starts and ends and takes the shortest way between them,
keeping straight on where two ways are equally long, and
each tram stop names its platform; Simfile
derives the tram's course along the track, turns included. The
[movement reference](https://simfile.org/reference/navigation/#maps) has the
grammar.

The world is pure YAML with no `dynamics` module, so the same file runs in a
web page through `simfile/browser`. It is the live world on
[simfile.org](https://simfile.org).

## Run it

From a clean clone, with Node.js 22.19 or later:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js validate examples/tram-street/Simfile
node dist/cli/index.js run examples/tram-street/Simfile --local --ticks 80 --out runs/tram-street
node dist/cli/index.js view runs/tram-street
```

`run` writes the ledger, telemetry and `report.json` to `runs/tram-street`.
The report holds the `market-fills` probe and the event that satisfied it.
Run it twice and the ledger is the same. Add `--seed another-seed` and the
market fills at a different tick.

## What to look at

- Every `presence.left` event names the `rule.fired` event that caused it.
- `service.boarded` and `service.alighted` show who rode the tram, and where.
- Walkers keep 0.65 m apart (`foot_spacing`), so a crowd at a corner waits.
