# Apron Operations

A multi-profile airfield apron in one pure-YAML Simfile. Three movement
profiles share one network with class-filtered ways, cyclic timed openings at
shared crossings, cross-profile node yielding, linked groups, a profile-aware
route planner, and per-profile/per-corridor flow sampling:

- `crew`: ground staff walking on `walkway` links at 1.5 m/s, resting at
  `terminal` or `apron` places, with `yield_priority: 15`.
- `tractor`: equipment haulers on `service_lane` links at 7.5 m/s, resting at
  `bay` or `apron` places, with `yield_priority: 5`.
- `craft`: large craft on `taxiway` and elevated `corridor` links (elevation
  90 m, `altitude: [0, 150]`) at 24 m/s, resting only at `stand` places, with
  `yield_priority: 25`.

Named actors `ada` and `ben` travel as linked group `boarding_crew` (`cohesion:
6`, `split: on_wait`, `rejoin: at_destination`), while cohort `ground_teams`
partitions 18 members into 3-person linked parties.

## Run it

From a clean clone, with Node.js 22.19 or later:

```bash
git clone https://github.com/noopolis/simfile.git
cd simfile
npm ci
npm run build
node dist/cli/index.js validate examples/apron/Simfile
node dist/cli/index.js run examples/apron/Simfile --local --ticks 120 --out runs/apron
node dist/cli/index.js view runs/apron
```
