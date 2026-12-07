import { parseFidelityOverrideSpec, type FidelityTickSpan } from "../schema/fidelity.js";
import type { MoltnetArtifactKind } from "../runtime/trace.js";

export type ComposedCommandMode = "live" | "lifecycle-replay-smoke";

export interface ParsedRunOptions {
  readonly actsPath?: string;
  readonly clock?: string;
  readonly composedMode?: ComposedCommandMode;
  readonly fidelitySchedule?: readonly FidelityTickSpan[];
  readonly local: boolean;
  readonly moltnetArtifact?: MoltnetArtifactKind;
  readonly outDir?: string;
  readonly path: string;
  readonly runId?: string;
  readonly seed?: string;
  readonly spawnfileReport?: string;
  readonly targetContext?: string;
  readonly ticks?: number;
  readonly tripDetail?: "crowd" | "everyone";
  readonly view: boolean;
  readonly wasmCore?: boolean;
}

type MutableRunOptions = {
  -readonly [Key in keyof Omit<ParsedRunOptions, "local" | "path" | "view">]?:
    ParsedRunOptions[Key];
} & {
  local?: boolean;
  path?: string;
  view?: boolean;
};

const valueFlags = Object.freeze({
  "--acts": "actsPath",
  "--clock": "clock",
  "--out": "outDir",
  "--run-id": "runId",
  "--seed": "seed",
  "--spawnfile-report": "spawnfileReport",
  "--context": "targetContext",
} as const);

const flagValue = (
  arg: string,
  argv: readonly string[],
  index: number,
  flag: string,
): { readonly consumed: number; readonly value?: string } | undefined => {
  if (arg === flag) {
    const value = argv[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith("--")) {
      throw new TypeError(`Missing value for ${flag}`);
    }
    return { consumed: 2, value };
  }
  if (arg.startsWith(`${flag}=`)) {
    const value = arg.slice(flag.length + 1);
    if (value.length === 0) throw new TypeError(`Missing value for ${flag}`);
    return { consumed: 1, value };
  }
  return undefined;
};

const parseTicks = (value: string): number => {
  const ticks = Number(value);
  if (!Number.isSafeInteger(ticks) || ticks < 0) {
    throw new TypeError("Invalid value for --ticks");
  }
  return ticks;
};

/** Parses the complete run flag surface without opening lifecycle authority. */
export const parseRunArguments = (argv: readonly string[]): ParsedRunOptions => {
  const options: MutableRunOptions = {};
  for (let index = 0; index < argv.length;) {
    const arg = argv[index]!;
    if (arg === "--local" || arg === "--view" || arg === "--wasm-core") {
      const key = arg === "--local" ? "local" : arg === "--view" ? "view" : "wasmCore";
      if (options[key]) throw new TypeError(`Duplicate flag ${arg}`);
      options[key] = true;
      index += 1;
      continue;
    }
    const ticks = flagValue(arg, argv, index, "--ticks");
    if (ticks !== undefined) {
      if (options.ticks !== undefined) throw new TypeError("Duplicate flag --ticks");
      options.ticks = parseTicks(ticks.value!);
      index += ticks.consumed;
      continue;
    }
    const artifact = flagValue(arg, argv, index, "--moltnet-artifact");
    if (artifact !== undefined) {
      if (options.moltnetArtifact !== undefined) {
        throw new TypeError("Duplicate flag --moltnet-artifact");
      }
      if (artifact.value !== "delivery" && artifact.value !== "transcript") {
        throw new TypeError("Invalid value for --moltnet-artifact");
      }
      options.moltnetArtifact = artifact.value;
      index += artifact.consumed;
      continue;
    }
    const detail = flagValue(arg, argv, index, "--trip-detail");
    if (detail !== undefined) {
      if (options.tripDetail !== undefined) throw new TypeError("Duplicate flag --trip-detail");
      if (detail.value !== "crowd" && detail.value !== "everyone") throw new TypeError("Invalid value for --trip-detail");
      options.tripDetail = detail.value;
      index += detail.consumed;
      continue;
    }
    const fidelity = flagValue(arg, argv, index, "--fidelity");
    if (fidelity !== undefined) {
      if (options.fidelitySchedule !== undefined) throw new TypeError("Duplicate flag --fidelity");
      options.fidelitySchedule = parseFidelityOverrideSpec(fidelity.value!);
      index += fidelity.consumed;
      continue;
    }
    const mode = flagValue(arg, argv, index, "--mode");
    if (mode !== undefined) {
      if (options.composedMode !== undefined) {
        throw new TypeError("Duplicate flag --mode");
      }
      if (mode.value !== "live" && mode.value !== "lifecycle-replay-smoke") {
        throw new TypeError("Invalid value for --mode");
      }
      options.composedMode = mode.value;
      index += mode.consumed;
      continue;
    }
    let matched = false;
    for (const [flag, key] of Object.entries(valueFlags) as Array<
      [keyof typeof valueFlags, (typeof valueFlags)[keyof typeof valueFlags]]
    >) {
      const parsed = flagValue(arg, argv, index, flag);
      if (parsed === undefined) continue;
      if (options[key] !== undefined) throw new TypeError(`Duplicate flag ${flag}`);
      if (key === "targetContext" && !/^[a-z][a-z0-9_-]{0,63}$/u.test(parsed.value!)) {
        throw new TypeError("Invalid value for --context");
      }
      options[key] = parsed.value;
      index += parsed.consumed;
      matched = true;
      break;
    }
    if (matched) continue;
    if (arg.startsWith("-")) throw new TypeError(`Unknown flag ${arg}`);
    if (options.path !== undefined) {
      throw new TypeError(`Unexpected positional argument ${arg}`);
    }
    options.path = arg;
    index += 1;
  }
  if (options.path === undefined) throw new TypeError("Missing Simfile path");
  return Object.freeze({ ...options, local: options.local ?? false,
    path: options.path, view: options.view ?? false });
};
