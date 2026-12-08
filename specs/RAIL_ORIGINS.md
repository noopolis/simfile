# Off-map rail origins

Population groups may declare **rail origins** instead of depot homes. A rail origin
names a timetable-backed service line and the hub stop where inbound riders alight.
Evening return trips board the same line toward the map edge.

## Registry (`population` entry)

On a cohort group:

```json
{
  "railOrigin": {
    "hub": "centraal-station",
    "edge": "edge-west",
    "lines": ["ic-berlin-amsterdam", "sprinter-weesp-centraal"]
  }
}
```

- `hub` — existing `session.transitHubs` key (platform stop inside the map).
- `board` — terminal or edge corridor stop where the scheduled vehicle enters the map.
- `lines` — `services` keys compiled from the city transit pack (NS/GTFS-backed).

Groups with `railOrigin` must not set `home: { kinds: ["depot"] }` for the same role.

## Services (city transit)

Intercity and regional lines are ordinary `simfile.services` entries whose routes use
edge corridor geometry. Headways follow public timetable sources cited in
`packages/registry/cities/<id>/transit.json` (NS API / GTFS).

## Proof metrics

For hub `H` during morning window `08:00–09:00`:

- `service.alighted` at stops tagged with hub `H` on rail lines **>** `service.boarded` at `H` toward the city.

Evening `17:00–19:00` reverses the inequality.

## City-agnostic compile

Noopolis compiles registry `railOrigin` into cohort `home` anchors at the hub alighting
stop and into Simfile group-flow legs that ride declared lines. Simfile owns scheduled
vehicle motion only; noopolis registry owns declarations.