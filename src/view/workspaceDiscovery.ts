import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { SIMFILE_VERSIONS } from "../schema/model.js";

import { parseProjectViewerExtensions } from "../viewer-extension/projectDeclaration.js";
import {
  loadViewerExtensionDescriptors,
  type ViewerExtensionMount,
} from "./viewerExtensions.js";

export interface WorkspaceRunEntry {
  readonly id: string;
  readonly dir: string;
  readonly group: string;
  readonly runId: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly createdAt?: string;
  readonly ticks?: number;
  readonly engine?: string;
  readonly hasSpatial: boolean;
  /** `trace` marks a local `simfile run --local` directory rather than a sealed run record. */
  readonly format?: "trace";
}

export interface WorkspaceSimfileEntry {
  readonly id: string;
  readonly path: string;
  readonly group: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
}

export interface DiscoveredWorkspace {
  readonly rootDir: string;
  readonly rootName: string;
  readonly runs: readonly WorkspaceRunEntry[];
  readonly simfiles: readonly WorkspaceSimfileEntry[];
  readonly extensions: readonly ViewerExtensionMount[];
}

const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".next",
  ".svn",
  ".worktrees",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "vendor",
]);

const MAX_DEPTH = 6;
const MAX_DIRS = 12_000;
const MAX_RUNS_PER_DIR = 25;

const toPosix = (value: string): string => value.split(path.sep).join("/");

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const asString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
};

const isRunsDirName = (segment: string): boolean =>
  segment === "runs" || segment.startsWith("runs-");

const deriveGroup = (relativePosix: string): string => {
  const parts = relativePosix.split("/").filter(Boolean);
  const runsIndex = parts.findIndex(isRunsDirName);
  if (runsIndex > 0) return parts.slice(0, runsIndex).join("/");
  const scenariosIndex = parts.indexOf("scenarios");
  if (scenariosIndex > 0) return parts.slice(0, scenariosIndex).join("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "root";
};

const isSimfileName = (fileName: string): boolean =>
  fileName === "Simfile" || (fileName.startsWith("Simfile.") && !fileName.endsWith(".md") && !fileName.endsWith(".json"));

const EMPTY_FILE_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const readRunEntry = async (
  rootDir: string,
  dir: string,
): Promise<WorkspaceRunEntry | null> => {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as unknown;
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.version !== "simfile.run-manifest.v1") return null;
  const runId = asString(raw, "run_id") ?? path.basename(dir);
  const world = isObject(raw.world) ? raw.world : undefined;
  const meta = world && isObject(world.meta) ? world.meta : undefined;
  const artifacts = Array.isArray(raw.artifacts) ? raw.artifacts : [];
  const hasViewerExtension = artifacts.some(
    (entry) => isObject(entry) && entry.path === "viewer-extensions.json",
  );
  const hasSpatial = hasViewerExtension || artifacts.some(
    (entry) => isObject(entry) && typeof entry.path === "string"
      && entry.sha256 !== EMPTY_FILE_SHA256
      && (entry.path.includes("spatial") || entry.path === "frames.jsonl" || entry.path === "raw/frames.jsonl" || entry.path === "world/spatial.jsonl"),
  );
  const id = toPosix(path.relative(rootDir, dir));
  const name = (meta ? asString(meta, "name") : undefined)
    ?? (world ? asString(world, "simfile_name") : undefined)
    ?? path.basename(dir);
  const title = meta ? asString(meta, "title") : undefined;
  const description = meta ? asString(meta, "description") : undefined;
  const ticks = world && typeof world.ticks === "number" ? world.ticks : undefined;
  return {
    id,
    dir,
    group: deriveGroup(id),
    runId,
    name,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(asString(raw, "created_at") ? { createdAt: asString(raw, "created_at") } : {}),
    ...(ticks !== undefined ? { ticks } : {}),
    ...(asString(raw, "engine") ? { engine: asString(raw, "engine") } : {}),
    hasSpatial,
  };
};

/** A local run directory: `manifest.yaml` naming `viewer-trace.json` and `ledger.jsonl`. */
const readTraceRunEntry = async (
  rootDir: string,
  dir: string,
): Promise<WorkspaceRunEntry | null> => {
  let raw: unknown;
  try {
    raw = YAML.parse(await readFile(path.join(dir, "manifest.yaml"), "utf8")) as unknown;
  } catch {
    return null;
  }
  if (!isObject(raw) || !isObject(raw.artifacts)) return null;
  const artifacts = raw.artifacts;
  if (artifacts.viewer_trace !== "viewer-trace.json" || artifacts.ledger !== "ledger.jsonl") return null;
  let createdAt: string | undefined;
  try {
    createdAt = (await stat(path.join(dir, "viewer-trace.json"))).mtime.toISOString();
  } catch {
    return null;
  }
  const id = toPosix(path.relative(rootDir, dir));
  return {
    id,
    dir,
    group: deriveGroup(id),
    runId: asString(raw, "run_id") ?? path.basename(dir),
    name: asString(raw, "run_name") ?? path.basename(dir),
    createdAt,
    ...(typeof raw.ticks === "number" ? { ticks: raw.ticks } : {}),
    engine: "simfile.local",
    format: "trace",
    hasSpatial: true,
  };
};

const readSimfileEntry = async (
  rootDir: string,
  filePath: string,
): Promise<WorkspaceSimfileEntry | null> => {
  try {
    const raw = YAML.parse(await readFile(filePath, "utf8")) as unknown;
    if (!isObject(raw) || !(SIMFILE_VERSIONS as readonly unknown[]).includes(raw.simfile_version)) return null;
    const meta = isObject(raw.meta) ? raw.meta : undefined;
    const name = asString(raw, "name") ?? (meta ? asString(meta, "name") : undefined);
    if (!name) return null;
    const id = toPosix(path.relative(rootDir, filePath));
    const title = meta ? asString(meta, "title") : undefined;
    const description = meta ? asString(meta, "description") : undefined;
    return {
      id,
      path: filePath,
      group: deriveGroup(id),
      name,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
    };
  } catch {
    return null;
  }
};

const loadProjectExtensions = async (
  projectDir: string,
  seenIds: Set<string>,
): Promise<ViewerExtensionMount[]> => {
  const declarationPath = path.join(projectDir, "viewer-extensions.json");
  try {
    const bytes = await readFile(declarationPath);
    const parsed = parseProjectViewerExtensions(bytes, declarationPath);
    const loaded: ViewerExtensionMount[] = [];
    for (const declaration of parsed.extensions) {
      if (seenIds.has(declaration.id)) continue;
      if (declaration.module_sha256 !== undefined || declaration.asset_tree_sha256 !== undefined) continue;
      const descriptorPath = path.resolve(projectDir, declaration.descriptor);
      const relative = path.relative(projectDir, descriptorPath);
      if (relative === ".." || relative.startsWith(`..${path.sep}`)) continue;
      try {
        const [mount] = await loadViewerExtensionDescriptors([descriptorPath]);
        if (mount && mount.id === declaration.id && !seenIds.has(mount.id)) {
          seenIds.add(mount.id);
          loaded.push(mount);
        }
      } catch {
        // Skip unbuilt or missing local extensions so one extension never blocks workspace browsing.
      }
    }
    return loaded;
  } catch {
    return [];
  }
};

export const discoverWorkspace = async (
  rootInput: string,
  options: Readonly<{ ignoreExtensions?: boolean }> = {},
): Promise<DiscoveredWorkspace | null> => {
  let rootDir = path.resolve(rootInput);
  try {
    const info = await stat(rootDir);
    if (info.isFile()) {
      if (!isSimfileName(path.basename(rootDir))) return null;
      const parent = path.dirname(rootDir);
      rootDir = path.basename(parent) === "scenarios" ? path.dirname(parent) : parent;
    } else if (!info.isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }

  const runs: WorkspaceRunEntry[] = [];
  const simfiles: WorkspaceSimfileEntry[] = [];
  const extensions: ViewerExtensionMount[] = [];
  const seenExtensionIds = new Set<string>();
  let visitedDirs = 0;

  const queue: Array<{ dir: string; depth: number; insideRuns: boolean }> = [
    { dir: rootDir, depth: 0, insideRuns: false },
  ];

  while (queue.length > 0 && visitedDirs < MAX_DIRS) {
    const current = queue.shift()!;
    if (current.depth > MAX_DEPTH) continue;
    visitedDirs += 1;

    if (current.depth > 0) {
      const runEntry = await readRunEntry(rootDir, current.dir) ?? await readTraceRunEntry(rootDir, current.dir);
      if (runEntry !== null) {
        runs.push(runEntry);
        continue;
      }
    }

    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((left, right) => left.name.localeCompare(right.name));
    const subdirs: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        subdirs.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!current.insideRuns && isSimfileName(entry.name)) {
        const simEntry = await readSimfileEntry(rootDir, fullPath);
        if (simEntry !== null) simfiles.push(simEntry);
      } else if (!current.insideRuns && !options.ignoreExtensions && entry.name === "viewer-extensions.json") {
        const loaded = await loadProjectExtensions(current.dir, seenExtensionIds);
        extensions.push(...loaded);
      }
    }

    const isRunsFolder = isRunsDirName(path.basename(current.dir));
    const selectedDirs = isRunsFolder && subdirs.length > MAX_RUNS_PER_DIR
      ? subdirs.slice(-MAX_RUNS_PER_DIR)
      : subdirs;
    for (const fullPath of selectedDirs) {
      queue.push({
        dir: fullPath,
        depth: current.depth + 1,
        insideRuns: current.insideRuns || isRunsFolder,
      });
    }
  }

  if (runs.length === 0 && simfiles.length === 0) return null;

  runs.sort((left, right) => {
    if (left.hasSpatial !== right.hasSpatial) return left.hasSpatial ? -1 : 1;
    const leftMulti = (left.ticks ?? 0) > 1;
    const rightMulti = (right.ticks ?? 0) > 1;
    if (leftMulti !== rightMulti) return leftMulti ? -1 : 1;
    const leftDate = left.createdAt ?? "";
    const rightDate = right.createdAt ?? "";
    if (leftDate !== rightDate) return rightDate.localeCompare(leftDate);
    return left.id.localeCompare(right.id);
  });
  simfiles.sort((left, right) => left.id.localeCompare(right.id));

  return {
    rootDir,
    rootName: path.basename(rootDir),
    runs,
    simfiles,
    extensions,
  };
};
