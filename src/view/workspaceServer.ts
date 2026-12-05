import type { IncomingMessage, ServerResponse } from "node:http";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import {
  loadRunReplayBundle,
  runReplayMetaResponse,
  type RunReplayBundle,
} from "./runReplayBundle.js";
import type { ViewerServerConfig } from "./server.js";
import { loadTraceRunReplay } from "./traceRunReplay.js";
import type { ViewerExtensionMount } from "./viewerExtensions.js";
import {
  discoverWorkspace,
  type DiscoveredWorkspace,
  type WorkspaceRunEntry,
  type WorkspaceSimfileEntry,
} from "./workspaceDiscovery.js";

const execFileAsync = promisify(execFile);
const MAX_CACHED_BUNDLES = 8;

const sendJson = (res: ServerResponse, body: unknown, status = 200): void => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

const readJsonBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
};

const pickLocalSimfilePath = async (): Promise<string | null> => {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("osascript", [
      "-e",
      'POSIX path of (choose file with prompt "Select a Simfile to load into the console")',
    ]);
    const picked = stdout.trim();
    return picked.length > 0 ? picked : null;
  } catch {
    return null;
  }
};

const hasLegacyViewerTrace = async (dirPath: string): Promise<boolean> => {
  try {
    await access(path.join(path.resolve(dirPath), "viewer-trace.json"));
    return true;
  } catch {
    return false;
  }
};

export interface WorkspaceServerSession {
  readonly workspace: DiscoveredWorkspace;
  readonly extensions: readonly ViewerExtensionMount[];
  handleRequest(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean>;
}

const mergeExtensions = (
  explicit: readonly ViewerExtensionMount[],
  discovered: readonly ViewerExtensionMount[],
): readonly ViewerExtensionMount[] => {
  const byId = new Map<string, ViewerExtensionMount>();
  for (const mount of explicit) byId.set(mount.id, mount);
  for (const mount of discovered) {
    if (!byId.has(mount.id)) byId.set(mount.id, mount);
  }
  return [...byId.values()];
};

const queryRunId = (urlText: string | undefined): string | undefined => {
  if (!urlText) return undefined;
  const parsed = new URL(urlText, "http://127.0.0.1");
  const value = parsed.searchParams.get("run");
  return value && value.length > 0 ? value : undefined;
};

export const createWorkspaceServerSession = async (
  config: ViewerServerConfig,
): Promise<WorkspaceServerSession | null> => {
  if (config.mode !== "replay" || config.statePath) return null;
  if (await hasLegacyViewerTrace(config.sourcePath)) return null;

  const initial = await discoverWorkspace(config.sourcePath, {
    ignoreExtensions: config.recordedViewerExtensions === "ignored",
  });
  if (initial === null) return null;

  const extensions = [...mergeExtensions(config.extensions ?? [], initial.extensions)];
  const runById = new Map<string, WorkspaceRunEntry>(
    initial.runs.map((run) => [run.id, run] as const),
  );
  const simfileById = new Map<string, WorkspaceSimfileEntry>(
    initial.simfiles.map((sim) => [sim.id, sim] as const),
  );
  const bundleCache = new Map<string, RunReplayBundle>();

  const buildPublicCatalog = () => {
    const runs = [...runById.values()].map(({ dir: _dir, ...rest }) => rest);
    const simfiles = [...simfileById.values()].map(({ path: _path, ...rest }) => rest);
    return {
      version: "simfile.workspace.v1" as const,
      rootName: initial.rootName,
      defaultRunId: runs[0]?.id,
      runs,
      simfiles,
    };
  };

  const registerTargetPath = async (targetPath: string): Promise<{
    readonly groupId?: string;
    readonly addedRuns: number;
    readonly addedSimfiles: number;
  }> => {
    const discovered = await discoverWorkspace(targetPath, {
      ignoreExtensions: config.recordedViewerExtensions === "ignored",
    });
    if (discovered === null) {
      throw new Error(`No Simfile or recorded runs found at ${targetPath}`);
    }

    const prefix = discovered.rootName;
    let addedRuns = 0;
    let addedSimfiles = 0;
    let firstGroupId: string | undefined;

    const qualify = (value: string): string => {
      const normalized = value === "root" ? prefix : value;
      return normalized.startsWith(`${prefix}/`) || normalized === prefix
        ? normalized
        : `${prefix}/${normalized}`;
    };

    for (const sim of discovered.simfiles) {
      const group = qualify(sim.group);
      const id = qualify(sim.id);
      if (!firstGroupId) firstGroupId = group;
      if (!simfileById.has(id)) {
        simfileById.set(id, { ...sim, id, group });
        addedSimfiles += 1;
      }
    }

    for (const run of discovered.runs) {
      const group = qualify(run.group);
      const id = qualify(run.id);
      if (!firstGroupId) firstGroupId = group;
      if (!runById.has(id)) {
        runById.set(id, { ...run, id, group });
        addedRuns += 1;
      }
    }

    for (const ext of discovered.extensions) {
      if (!extensions.some((existing) => existing.id === ext.id)) {
        extensions.push(ext);
      }
    }

    return { groupId: firstGroupId, addedRuns, addedSimfiles };
  };

  const loadRun = async (requestedId?: string): Promise<RunReplayBundle | null> => {
    const key = requestedId ?? [...runById.keys()][0];
    if (!key) return null;
    const entry = runById.get(key);
    if (!entry) return null;
    const cached = bundleCache.get(key);
    if (cached) {
      bundleCache.delete(key);
      bundleCache.set(key, cached);
      return cached;
    }
    const extensionIdentities = extensions.map((extension) => ({
      id: extension.id,
      status: "recorded" as const,
    }));
    const bundle = await loadRunReplayBundle({
      ...config,
      extensionIdentities,
      sourcePath: entry.dir,
    });
    if (bundle === null) return null;
    bundleCache.set(key, bundle);
    if (bundleCache.size > MAX_CACHED_BUNDLES) {
      const oldest = bundleCache.keys().next().value;
      if (oldest !== undefined) bundleCache.delete(oldest);
    }
    return bundle;
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (pathname === "/api/workspace") {
      sendJson(res, buildPublicCatalog());
      return true;
    }

    if (pathname === "/api/workspace/open" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const requestedPath = typeof body.path === "string" && body.path.trim().length > 0
          ? body.path.trim()
          : await pickLocalSimfilePath();
        if (!requestedPath) {
          sendJson(res, { cancelled: true, catalog: buildPublicCatalog() });
          return true;
        }
        const registered = await registerTargetPath(requestedPath);
        sendJson(res, {
          cancelled: false,
          ...registered,
          catalog: buildPublicCatalog(),
        });
      } catch (error) {
        sendJson(res, { error: error instanceof Error ? error.message : String(error) }, 400);
      }
      return true;
    }

    if (pathname !== "/api/timeline" && pathname !== "/api/world" && pathname !== "/api/run-meta") {
      return false;
    }

    const requested = queryRunId(req.url);
    const requestedEntry = runById.get(requested ?? [...runById.keys()][0] ?? "");
    if (requestedEntry?.format === "trace") {
      const local = await loadTraceRunReplay(requestedEntry.dir);
      if (!local) {
        sendJson(res, { error: `Run not readable: ${requestedEntry.id}` }, 404);
        return true;
      }
      if (pathname === "/api/timeline") sendJson(res, local.timeline);
      else if (pathname === "/api/world") sendJson(res, { now: requestedEntry.createdAt, run_id: local.world.run_id, run_name: local.world.run_name, trace: local.world });
      else sendJson(res, local.meta);
      return true;
    }
    const replay = await loadRun(requested);
    if (!replay) {
      sendJson(res, { error: requested ? `Run not found: ${requested}` : "No recorded runs in workspace" }, 404);
      return true;
    }

    if (pathname === "/api/timeline") {
      sendJson(res, replay.timeline);
      return true;
    }
    if (pathname === "/api/world") {
      sendJson(res, {
        now: replay.model.createdAt,
        run_id: replay.world.run_id,
        run_name: replay.world.run_name,
        trace: replay.world,
      });
      return true;
    }
    sendJson(res, runReplayMetaResponse(replay));
    return true;
  };

  return {
    workspace: initial,
    extensions,
    handleRequest,
  };
};
