# Simfile Schema

This folder owns the public Simfile 0.2 validation surface, and reads 0.1 files by
lowering them to 0.2.

## Files

- `identifier.ts` owns the shared generic Simfile identifier pattern, schema, and parser helpers.
- `model.ts` defines the structural Zod schema and exported TypeScript types.
- `movement.ts` defines places, routes and individual or shared moves for the model.
  A place's optional `at` is the node it stands at (a point name before a map lowers).
- `actors.ts` holds top-level `movement` (`walk_speed`, 0.3 to 3 m/s) and `actors`
  (each actor's own `walk_speed`, `speed`, `profile`, `classes`, `policy`, `access`, `senses`, `affordances`,
  `entity` and `goals`).
- `profiles.ts` and `profiles-semantic.ts` define `movement_profiles` (speed, size, classes,
  `rest_classes`, `yield_priority`, optional `altitude` band), top-level `groups` and cohort
  `group_size` options, profile/class resolution helpers, and cross-record validation.
- `fidelity.ts` defines the top-level `fidelity` block (`default`, `spans`, `encounters`),
  `FidelityTickSpan`, and `--fidelity` override parsing/formatting.
- `access.ts` is the one permission place: the `access` sets, the permission
  keys actors and cohorts share, the `world` id schema, and the readers every
  consumer uses: `holderGrants` (a set plus inline additions), `engineGrants`
  (the goal engine's own references), `worldAccess` and `worldParticipants`
  (actors with an `entity`, holding their world-surface references, as the
  world server binds them) and `isEngineActor` (a mechanical policy, or an
  agent with a presence).
- `access-semantic.ts` checks unused access sets for undeclared instrument or
  world-surface references, refuses unknown access names, a world-surface
  reference on an actor without an entity or on a cohort, and an entity in a
  world with no id, and warns when a seat-only agent holds engine grants.
- `version.ts` lowers a 0.1 document to 0.2 (one plan, applied to parsed data
  by `parse.ts` and written into the source by `simfile migrate`), refuses
  0.2 keys in a 0.1 file, guides 0.2 files away from removed `grants` keys,
  refuses 0.1 `world.grants` naming engine-reserved references, and owns
  `migrateSimfileSource` (re-parsing and verifying model parity before returning).
  The versions themselves (`SIMFILE_VERSIONS`) live in `model.ts`.
- `version-text.ts` writes a migration plan into the source text without
  overlapping edits, handling aliased holders, empty block grants, and comments
  inside rewritten `grants` blocks.
- `goals.ts` holds the goal record, the goal engine's senses (`sense:agenda`,
  `sense:here`, `sense:instrument/<id>`) and affordance (`affordance:go`), and
  `policies` with the one built-in kind, `goal_seeker`, and its closed
  parameters (`estimate: planner` names its `planner`).
- Goals take `takes` (the actor's rule of thumb) and `through` (waypoints, each
  a place or a soft `{at, detour}`, `throughEntrySchema`, shared with the go act).
- `instruments.ts` holds top-level `instruments`: the one kind,
  `route_planner`, with `latency`, `refresh` and `error`.
- `goals-semantic.ts` checks actors against policies, places, instruments and
  their grants: a policy that reads a sense (its planner's included) or uses an
  affordance its actor is not granted is refused, as is a grant or policy
  naming an undeclared instrument.
- `walking.ts` answers, from the source alone, an actor's walking speed and the
  node it stands at in a place (its `foot_places` spot, its `foot_starts` spot at
  its starting place, else the place's `at`). The runtime derives walks from it.
- `cohorts.ts` holds top-level `cohorts` (count, seed, policy, start anchor,
  access and senses and affordances, `params` checked against the policy's bounded parameter schema,
  anchors, goals with spreads), the drawn-value forms, `trip_detail` values and
  member ids (`<cohort>.<index>`, `parseMemberId`).
- `cohorts-semantic.ts` checks cohorts against policies, places, anchors and
  instruments, refuses member-shaped presence ids and shared seeds, and warns
  about an unfiltered `event:` atom that would record every crowd trip.
- `event-atoms.ts` lists every `event:` atom rules, generators and probes react
  to, and the event kinds a crowd member's travel can mint.

Optional `bodies` start at a named place with `size` [length, width, height]
and `at` [x, y, z, heading in radians]. A route's `clearance` maps the leading
actor of a move to its body and path. Each path row is
[progress, x, y, z, heading], with increasing progress from zero to one.
A bidirectional route can supply a separate `reverse_path`. A binding of
`{blocked: true}` leaves the party at its original place.

Optional `services` declare circulating bodies. A line has a `mode` and an
ordered list of stops. Each stop names its `id`, `dwell_ticks`, `travel_ticks`
and a physical `path` to the next stop. The final path returns to the first.
A line can name a stop as its `terminal`, and a `capacity` of riders per body. Its dwell determines the layover
and a return visit marks a completed lap.
A body with `service: {line, start}` starts at that stop's pose. A route
can bind a `ride: {line, board, alight, access_ticks, exit_ticks}` to this
service, or mark its ride blocked when neither endpoint is connected.

An optional `navigation` declares posed nodes, directed links with optional
section ids, and tick-indexed section changes. A body's clearance course or a
scheduled service leg can join the network with `via` progress/node pairs.
`navigation.ts` checks that these markers lie on the authored path and follow
real directed links. A route's optional walking course, a scheduled ride's
access and exit, and the two stationary ends of a private path can use this
same graph. The public README specifies live changes and pedestrian samples.

Navigation can declare `foot_spacing`, local diameters in `foot_clearance`, initially occupied nodes in
`foot_starts`, and `single_file` section IDs. Each walking binding can
declare individual `by_agent` gates for actors starting or ending apart.
`foot_places` maps an actor and destination to the node occupied on an otherwise unbound arrival.
`foot_detail` (`adaptive` by default, or `full`), `foot_interest` (extra metres of interest
radius) and `detail_radius` (Simfile 0.2: metres around in-world observers where cohort
members run at full physical detail, defaulting to `30 * foot_spacing`) tune pedestrian
interest management; see `docs/FOOT_INTEREST.md` and `docs/GOALS_AND_TRIPS.md`.

An optional top-level `map` is the authored form of that network: named
points and ways, inline or in a GeoJSON file beside the Simfile. `parse.ts`
lowers it before the structural schema runs, so `navigation` nodes, links,
gate markers and service courses stay the only form the engine sees.

- `map-grammar.ts` reads way chains (`a - b > c`).
- `map-model.ts` holds the map schema, the shared map form both packagings read
  into, the one position order (`[x, z]` or `[x, z, elevation]`), the map file
  cap, the 3 cm nearness and the `mapError` field-path error.
- `map-geojson.ts` reads a GeoJSON FeatureCollection into the shared form:
  Points by `id`, OpenStreetMap-style tag text, `bridge`/`tunnel` crossings.
- `map-json.ts` finds keys repeated within one JSON object.
- `map-joins.ts` refuses map file near-misses and stacked points.
- `map-graph.ts` sorts points into nodes and pairs into links, independent of
  source order, and owns the browser-stable heading and distance helpers.
- `map-shortest.ts` finds the shortest way; equal ways go by fewest turns, then
  straight on first, then the lower node number.
- `map-courses.ts` derives service legs (shortest way, headings from the longer
  segment, shuttles facing along the track where a line turns back), walking
  progress by distance, and markers found on authored paths.
- `map-lower.ts` replaces every point name in navigation, routes, bodies and
  stops with node numbers and courses, and derives walks written by their ends. It must stay free of Node builtins.
- `map-file.ts` is the CLI-side reader for referenced map and `data` sidecar files: it stays
  inside the Simfile's folder and checks size caps before reading.
- `data.ts` defines the Simfile 0.2 external `data` sidecar schema (`places`, `navigation`,
  `routes`, `services`, `bodies`), per-file and combined caps (`DATA_FILE_MAX_CODE_UNITS`,
  `DATA_TOTAL_MAX_CODE_UNITS`), and `resolveSimfileData` (path, cap, SHA-256 verification,
  duplicate-key checks, and one-reading exclusivity; free of Node builtins).
- `map.test-helper.ts` holds the small map worlds, the sidecar rewrite and the
  tram-street loader the tests share. The fixture keeps its map in
  `fixtures/maps/tram-street/street.geojson`; `fixtures/maps/tram-street-inline` is
  the same world written inline, and the sidecar rewrite of it must equal the
  fixture exactly. `map-lower.test.ts` is the tram-street golden equivalence and
  `map-determinism.test.ts` the source-order and inline-against-file test.
- `parse.ts` parses YAML or JSON text, lowers a 0.1 file to 0.2 and any `map`, and validates the structural schema.
- `dynamics.test.ts` covers the dynamics-specific schema and pure-validation boundary.
- `semantic.ts` performs cross-field checks such as duplicate ids.
- `index.ts` is the schema barrel.

## Rules

- Structural parsing belongs in `model.ts` and `parse.ts`.
- Cross-record checks belong in `semantic.ts`.
- Do not encode domain-specific worlds here; keep fields generic and composable.
