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
    "board": "ns-west-edge",
    "portal": "west-rail",
    "lines": ["ic-direct", "sprinter-zaandam"],
    "sources": ["NS dienstregeling 2025", "OVapi GTFS"]
  },
  "railDepart": {
    "hub": "centraal-station",
    "alight": "ns-west-edge",
    "portal": "west-rail",
    "lines": ["ic-direct", "sprinter-zaandam"]
  }
}
```

- `railOrigin` — inbound: live at `map-portal-<portal>`, ride `lines` from `board` to `hub` each morning.
- `railDepart` — outbound: live at ordinary `home` anchors in the map, work at `map-portal-<portal>`, ride from `hub` to `alight` each morning and back in the evening.
- `hub` — hub stop id (matches baked transit).
- `board` / `alight` — map-edge stop on corridor geometry declared in baked `transit.json`.
- `portal` — registry `transport.portals` id.
- `lines` — city `transport.lines` train ids compiled to `line-<id>` services.

Groups with `railOrigin` must not set `home: { kinds: ["depot"] }` for the same role. Corridor lines are baked into `packages/registry/cities/<id>/transit.json` from `transport.lines` train specs (authoring script `packages/builder/scripts/bake-rail-corridor-transit.ts`).

## Services (city transit)

Intercity and regional lines are ordinary `simfile.services` entries whose routes use
edge corridor geometry. Headways follow public timetable sources cited in
`packages/registry/cities/<id>/transit.json` (NS API / GTFS).

## Proof metrics

For hub `H` during morning window `08:00–09:00`:

- `service.alighted` at stops tagged with hub `H` on rail lines **>** `service.boarded` at `H` toward the city.

Evening `17:00–18:00` reverses the inequality (boardings at the hub exceed alightings).

## City-agnostic compile

Noopolis compiles registry `railOrigin` into cohort `home` anchors at the hub alighting
stop and into Simfile group-flow legs that ride declared lines. Simfile owns scheduled
vehicle motion only; noopolis registry owns declarations.