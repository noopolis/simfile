# External Data Sidecars (`data`)

This specification defines genre-neutral external data sidecar files for
Simfile 0.2. It lets a Simfile store large static data sections (such as
navigation graphs, place tables, routes, services, or initial bodies) in
separate files beside the Simfile, referenced by relative path and SHA-256
digest, while keeping runs deterministic, tamper-evident, and replayable in
both the CLI and `simfile/browser`.

Simfile stays genre-neutral: `data` names only existing Simfile schema
sections, never domain nouns.

## 1. Schema and Authoring Surface

Additive under `simfile_version: "0.2"`. A `0.1` Simfile declaring `data` is
refused (`run simfile migrate`). Existing `0.1` and `0.2` files without `data`
are unaffected and run byte-identically.

Top-level `data` is a non-empty map keyed by one or more allowed data section
names from the closed vocabulary:

- `places`
- `navigation`
- `routes`
- `services`
- `bodies`

Unknown section keys under `data` are refused.

```yaml
simfile_version: "0.2"
name: district-transit
clock:
  seed: district-01
  tick: 5s
data:
  navigation:
    path: ./world-data/navigation.json
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  places:
    path: ./world-data/places.json
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
```

Each entry is a strict object with two required keys:

- `path`: portable project-relative path starting with `./`, with `/`
  separators only, no `.`, `..`, or dot-prefixed segments, no backslashes, null
  bytes, query or fragment delimiters, or URL schemes, each segment matching
  `/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u`, and ending in `.json`, `.yaml`, or `.yml`.
- `sha256`: required lowercase 64-character hexadecimal SHA-256 digest
  (`/^[0-9a-f]{64}$/u`) of the sidecar file's exact UTF-8 bytes.

Rules:

1. **One reading**: a section declared under `data` must not also appear inline
   at the top level of the Simfile.
2. **Distinct paths**: two entries in `data` must not reference the same `path`.
3. **Section payload**: each sidecar file holds the exact value of its section,
   validated by the same schema as writing that section inline. JSON files
   reject duplicate keys within any object; YAML files reject duplicate keys
   and syntax errors.
4. **Lowering order**: `data` resolves before `map` lowering and before
   structural and semantic validation. A world may combine `map` with
   `data.places` (place `at` point names lower against the map), while
   combining `map` with `data.navigation` defining `nodes` or `links` is
   refused by the map lowering rule.

## 2. Determinism, Integrity, and Replay

- Both the Node CLI and `simfile/browser` hash the exact UTF-8 bytes of each
  sidecar file using the shared synchronous `sha256Hex` implementation and
  compare against `data.<section>.sha256`.
- A digest mismatch (tampered, modified, or truncated sidecar) is rejected with
  a validation error at `["data", section, "sha256"]`.
- A missing sidecar is rejected with a validation error at
  `["data", section, "path"]`.
- On disk (`readSimfileFiles`), every referenced `path` must resolve inside the
  Simfile's real directory (symlinks escaping the folder are refused) and
  decode as valid UTF-8.
- Local CLI runs (`simfile run --local`) record every loaded sidecar path and
  its SHA-256 digest in `manifest.yaml` under `source.files` (and in `streams`
  when cohorts are present).
- Splitting inline sections into sidecar files produces the exact same parsed
  `Simfile` model, guaranteeing byte-identical ledger, telemetry, report, and
  viewer trace output.

## 3. Size Caps

The main Simfile retains its 1 MiB cap
(`BROWSER_WORLD_MAX_SOURCE_CODE_UNITS = 1_048_576`). Sidecar files do not count
toward the main Simfile cap; instead they enforce their own bounds:

- **Per sidecar file**: `DATA_FILE_MAX_CODE_UNITS = 16_777_216` (16 MiB in
  UTF-16 code units, matching `MAP_FILE_MAX_CODE_UNITS`). On disk,
  `readSimfileFiles` refuses files whose byte size exceeds
  `3 * DATA_FILE_MAX_CODE_UNITS` before reading.
- **Total sidecars per Simfile**: `DATA_TOTAL_MAX_CODE_UNITS = 67_108_864`
  (64 MiB combined across all `data` entries).

Rationale: unbounded sidecars would permit memory exhaustion or sparse-file
denial of service in both the CLI and browser worker runtimes, while counting
sidecars against the 1 MiB main Simfile cap would defeat separating large
spatial graphs and place tables from authored world rules. Separate per-file
and aggregate caps bound memory predictably while allowing city-scale worlds to
grow freely.

## 4. Host Loading Contract

- **CLI**: `readSimfileFiles(simfilePath, source)` reads the referenced `map`
  file (if any) and every `data.<section>.path` file into `SimfileFiles`
  (`Record<string, string>` keyed by the exact relative path written in the
  Simfile) and passes it to `parseSimfileSource(source, { path, files })`.
- **Browser**: `createBrowserWorld(source, { runId, seed, ticks, files })`
  performs no I/O. The caller provides every referenced sidecar file's UTF-8
  text in `options.files[path]`, keyed identically to `data.<section>.path`.
