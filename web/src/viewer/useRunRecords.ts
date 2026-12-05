import { useCallback, useEffect, useRef, useState } from "react";

import {
  loadTimeline,
  pause,
  setActivePanel,
  setCursor,
  setLoadError,
  setOpenPortals,
} from "../store/timeline.js";
import { initialReplayPanel } from "./replayPanel.js";
import type { RunMeta } from "./RunMetaPanels.js";
import {
  fetchJson,
  fetchRecordedRun,
  fetchWorkspaceCatalog,
  readUrlRunParam,
  streamLiveRun,
  writeUrlRunParam,
} from "./runReplayLoader.js";
import type { ViewerContractTrace } from "./types.js";
import { buildWorkspaceGroups, type WorkspaceCatalog } from "./WorkspaceNav.js";

export type ShellMode = "run-replay" | "run-live" | "workspace";

/**
 * Loads what the run console shows: the shell mode, the workspace catalog,
 * and the selected recorded or live run. `onReset` clears shell-owned state
 * (open panels, presentation tick) whenever the shown run changes.
 */
export function useRunRecords(onReset: () => void) {
  const [worldTrace, setWorldTrace] = useState<ViewerContractTrace | null>(null);
  const [worldError, setWorldError] = useState<string | null>(null);
  const [runMeta, setRunMeta] = useState<RunMeta | null>(null);
  const [runMode, setRunMode] = useState<ShellMode | null>(null);
  const [workspaceCatalog, setWorkspaceCatalog] = useState<WorkspaceCatalog | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | undefined>();
  const [activeRunId, setActiveRunId] = useState<string | undefined>();
  const [loadingRunId, setLoadingRunId] = useState<string | undefined>();
  const [openingSimfile, setOpeningSimfile] = useState(false);
  const [skippedFrames, setSkippedFrames] = useState(0);
  const [sealed, setSealed] = useState(false);
  const loadSeqRef = useRef(0);
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;

  const selectSimfileGroup = useCallback((groupId: string): void => {
    loadSeqRef.current += 1;
    pause();
    setSelectedGroupId(groupId);
    setActiveRunId(undefined);
    setLoadingRunId(undefined);
    setOpenPortals([]);
    onResetRef.current();
    const url = new URL(window.location.href);
    if (url.searchParams.has("run")) {
      url.searchParams.delete("run");
      window.history.pushState({ groupId }, "", url.toString());
    }
  }, []);

  const openLocalSimfile = useCallback(async (): Promise<void> => {
    setOpeningSimfile(true);
    try {
      const response = await fetch("/api/workspace/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await response.json() as {
        cancelled?: boolean;
        error?: string;
        groupId?: string;
        catalog?: WorkspaceCatalog;
      };
      if (!response.ok) {
        if (data.error) setLoadError(data.error);
        return;
      }
      if (data.catalog) {
        setWorkspaceCatalog(data.catalog);
      }
      if (!data.cancelled && data.groupId) {
        selectSimfileGroup(data.groupId);
      }
    } finally {
      setOpeningSimfile(false);
    }
  }, [selectSimfileGroup]);

  const openRecordedRun = useCallback(async (runId?: string, syncUrl = false): Promise<void> => {
    const seq = ++loadSeqRef.current;
    pause();
    setLoadingRunId(runId);
    setLoadError("");
    setOpenPortals([]);
    onResetRef.current();
    try {
      const loaded = await fetchRecordedRun(runId);
      if (loadSeqRef.current !== seq) return;
      loadTimeline(loaded.timeline);
      setWorldTrace(loaded.worldTrace);
      setWorldError(loaded.worldError);
      setRunMeta(loaded.runMeta);
      setActiveRunId(runId);
      setActivePanel(initialReplayPanel(loaded.timeline, undefined, null));
      if (syncUrl && runId) writeUrlRunParam(runId);
    } catch (error) {
      if (loadSeqRef.current !== seq) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadSeqRef.current === seq) setLoadingRunId(undefined);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      const state = await fetchJson<{ mode?: string }>("/api/state");
      const mode: ShellMode = state.mode === "run-live"
        ? "run-live"
        : state.mode === "workspace"
          ? "workspace"
          : "run-replay";
      setRunMode(mode);

      if (mode === "workspace") {
        const catalog = await fetchWorkspaceCatalog();
        setWorkspaceCatalog(catalog);
        const groups = buildWorkspaceGroups(catalog);
        const requested = readUrlRunParam();
        const requestedRun = requested
          ? catalog.runs.find((run) => run.id === requested)
          : undefined;
        if (requestedRun) {
          setSelectedGroupId(requestedRun.group);
          await openRecordedRun(requestedRun.id, false);
        } else {
          setSelectedGroupId(groups[0]?.id);
        }
        return;
      }

      if (mode === "run-live") {
        await streamLiveRun(controller.signal, {
          onCursor: setCursor,
          onRunMeta: setRunMeta,
          onSealed: (nextMode) => {
            setRunMode(nextMode);
            setSealed(true);
          },
          onSkippedFrames: (delta) => setSkippedFrames((count) => count + delta),
          onTimeline: loadTimeline,
          onWorldTrace: setWorldTrace,
        });
        return;
      }

      await openRecordedRun(undefined, false);
    };

    void load().catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    });
    return () => controller.abort();
  }, [openRecordedRun]);

  useEffect(() => {
    if (runMode !== "workspace" || !workspaceCatalog) return;
    const onPopState = () => {
      const requested = readUrlRunParam();
      const matched = requested
        ? workspaceCatalog.runs.find((run) => run.id === requested)
        : undefined;
      if (matched) {
        setSelectedGroupId(matched.group);
        void openRecordedRun(matched.id, false);
      } else {
        setActiveRunId(undefined);
        pause();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [openRecordedRun, runMode, workspaceCatalog]);

  return {
    activeRunId,
    loadingRunId,
    openLocalSimfile,
    openRecordedRun,
    openingSimfile,
    runMeta,
    runMode,
    sealed,
    selectSimfileGroup,
    selectedGroupId,
    setSelectedGroupId,
    skippedFrames,
    workspaceCatalog,
    worldError,
    worldTrace,
  };
}
