import React, { useMemo } from "react";

import { LibraryNav, type LibraryGroup, type LibraryRow } from "../shell/index.js";

export interface WorkspaceRunItem {
  readonly id: string;
  readonly group: string;
  readonly runId: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly createdAt?: string;
  readonly ticks?: number;
  readonly engine?: string;
  readonly hasSpatial: boolean;
}

export interface WorkspaceSimfileItem {
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
}

export interface WorkspaceCatalog {
  readonly version: "simfile.workspace.v1";
  readonly rootName: string;
  readonly defaultRunId?: string;
  readonly runs: readonly WorkspaceRunItem[];
  readonly simfiles: readonly WorkspaceSimfileItem[];
}

export interface WorkspaceSimfileGroup {
  readonly id: string;
  readonly family: string;
  readonly label: string;
  readonly title?: string;
  readonly description?: string;
  readonly runs: readonly WorkspaceRunItem[];
  readonly simfiles: readonly WorkspaceSimfileItem[];
  readonly latestCreatedAt?: string;
}

const humanizeSlug = (slug: string): string =>
  slug
    .replace(/[-_]+/gu, " ")
    .replace(/\b([a-z])/gu, (_, ch: string) => ch.toUpperCase());

export const parseGroupName = (groupId: string): { readonly family: string; readonly name: string } => {
  const parts = groupId.split("/").filter(Boolean);
  if (parts.length <= 1) {
    return { family: "", name: humanizeSlug(parts[0] ?? groupId) };
  }
  return {
    family: parts[0]!,
    name: humanizeSlug(parts.slice(1).join(" / ")),
  };
};

export const shortRunLabel = (run: WorkspaceRunItem): string => {
  const parts = run.id.split("/");
  return parts[parts.length - 1] || run.runId;
};

export const buildWorkspaceGroups = (
  catalog: WorkspaceCatalog,
  query = "",
): WorkspaceSimfileGroup[] => {
  const needle = query.trim().toLowerCase();
  const map = new Map<string, { runs: WorkspaceRunItem[]; simfiles: WorkspaceSimfileItem[] }>();
  const ensure = (groupId: string) => {
    let bucket = map.get(groupId);
    if (!bucket) {
      bucket = { runs: [], simfiles: [] };
      map.set(groupId, bucket);
    }
    return bucket;
  };

  for (const sim of catalog.simfiles) {
    ensure(sim.group).simfiles.push(sim);
  }
  for (const run of catalog.runs) {
    ensure(run.group).runs.push(run);
  }

  return [...map.entries()]
    .map(([id, bucket]) => {
      const titled = bucket.simfiles.find((item) => item.title) ?? bucket.runs.find((item) => item.title);
      const described = bucket.simfiles.find((item) => item.description) ?? bucket.runs.find((item) => item.description);
      const parsed = parseGroupName(id);
      const sortedRuns = [...bucket.runs].sort((left, right) => {
        const leftDate = left.createdAt ?? "";
        const rightDate = right.createdAt ?? "";
        if (leftDate !== rightDate) return rightDate.localeCompare(leftDate);
        return left.id.localeCompare(right.id);
      });
      return {
        id,
        family: parsed.family,
        label: titled?.title ?? parsed.name,
        title: titled?.title,
        description: described?.description,
        runs: sortedRuns,
        simfiles: bucket.simfiles,
        latestCreatedAt: sortedRuns[0]?.createdAt,
      };
    })
    .filter((group) => {
      if (!needle) return true;
      const haystack = [
        group.id,
        group.family,
        group.label,
        group.description ?? "",
        ...group.simfiles.map((item) => `${item.name} ${item.title ?? ""}`),
        ...group.runs.map((item) => `${item.runId} ${item.name}`),
      ].join(" ").toLowerCase();
      return haystack.includes(needle);
    })
    .sort((left, right) => {
      const leftHasRuns = left.runs.length > 0;
      const rightHasRuns = right.runs.length > 0;
      if (leftHasRuns !== rightHasRuns) return leftHasRuns ? -1 : 1;
      const leftDate = left.latestCreatedAt ?? "";
      const rightDate = right.latestCreatedAt ?? "";
      if (leftDate !== rightDate) return rightDate.localeCompare(leftDate);
      return left.id.localeCompare(right.id);
    });
};

const groupSubtitle = (group: WorkspaceSimfileGroup): string => {
  if (group.runs.length === 0) return group.simfiles.length > 1 ? `${group.simfiles.length} Simfiles · no runs` : "no recorded runs";
  return group.runs.length === 1 ? "1 recorded run" : `${group.runs.length} recorded runs`;
};

/** The workspace library: one searchable row per Simfile, grouped by family. */
export function WorkspaceNav({
  catalog,
  onOpenDetails,
  onOpenSimfile,
  onSelectGroup,
  openingSimfile = false,
  recordingSummary,
  selectedGroupId,
}: {
  catalog: WorkspaceCatalog;
  onOpenDetails?: () => void;
  onOpenSimfile?: () => void;
  onSelectGroup: (groupId: string) => void;
  openingSimfile?: boolean;
  recordingSummary?: string;
  selectedGroupId?: string;
}) {
  const library = useMemo<LibraryGroup[]>(() => {
    const sections = new Map<string, LibraryRow[]>();
    for (const group of buildWorkspaceGroups(catalog)) {
      const key = group.family || "other";
      const rows = sections.get(key) ?? [];
      rows.push({
        id: group.id,
        mark: group.runs.some((run) => run.hasSpatial) ? "◇" : group.runs.length > 0 ? "∿" : "·",
        search: [group.id, group.description ?? "", ...group.runs.map((run) => `${run.runId} ${run.name}`)].join(" "),
        subtitle: group.description ?? groupSubtitle(group),
        title: group.label,
      });
      sections.set(key, rows);
    }
    return [...sections.entries()].map(([family, rows]) => ({ id: family, label: family, rows }));
  }, [catalog]);

  return (
    <LibraryNav
      {...(onOpenDetails && recordingSummary
        ? { footer: { onClick: onOpenDetails, summary: recordingSummary, title: "Recording details" } }
        : {})}
      emptyLabel="No matching simulations."
      groups={library}
      heading="Simulations"
      {...(onOpenSimfile ? { onOpenFile: onOpenSimfile } : {})}
      onSelect={onSelectGroup}
      openFileLabel="Open Simfile"
      openingFile={openingSimfile}
      searchLabel="Search simulations"
      {...(selectedGroupId ? { selectedId: selectedGroupId } : {})}
    />
  );
}

const formatRunDate = (iso?: string): string => {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export function SimfileRunsStage({
  group,
  loadingRunId,
  onSelectRun,
}: {
  group: WorkspaceSimfileGroup;
  loadingRunId?: string;
  onSelectRun: (runId: string) => void;
}) {
  const variantDefs = useMemo(() => {
    const names = group.simfiles
      .map((sim) => sim.id.split("/").pop() ?? "")
      .filter((name) => name.length > 0);
    return names.length > 1 ? names : [];
  }, [group.simfiles]);

  const distinctRunIds = useMemo(() => {
    const set = new Set(group.runs.map((run) => run.runId));
    return set.size > 1;
  }, [group.runs]);

  return (
    <section className="simfile-runs-stage" aria-label={`Runs for ${group.label}`}>
      <div className="simfile-runs-container">
        <header className="simfile-runs-header">
          {group.family ? (
            <span className="default-overview-kicker">{group.family}</span>
          ) : null}
          <h2 className="simfile-runs-title">{group.label}</h2>
          {group.description ? (
            <p className="simfile-runs-description">{group.description}</p>
          ) : null}
          {variantDefs.length > 0 ? (
            <div className="simfile-runs-defs">
              {variantDefs.map((name) => (
                <span className="simfile-def-pill" key={name}>
                  {name}
                </span>
              ))}
            </div>
          ) : null}
        </header>

        <div className="simfile-runs-section">
          <div className="simfile-runs-section-header">
            <span className="default-overview-section-label">
              Runs ({group.runs.length})
            </span>
            <span className="workspace-nav-count">newest first</span>
          </div>

          {group.runs.length > 0 ? (
            <div className="simfile-runs-list-card">
              <ul className="simfile-runs-table">
                {group.runs.map((run) => {
                  const loading = run.id === loadingRunId;
                  const label = shortRunLabel(run);
                  const showSub = distinctRunIds && run.runId !== label;
                  return (
                    <li key={run.id}>
                      <button
                        className="simfile-run-row"
                        disabled={loading}
                        onClick={() => onSelectRun(run.id)}
                        type="button"
                      >
                        <span
                          aria-hidden="true"
                          className={`workspace-run-dot${run.hasSpatial ? " is-spatial" : ""}`}
                        />
                        <span className="simfile-run-row-main">
                          <span className="simfile-run-row-name">{label}</span>
                          {showSub ? (
                            <span className="simfile-run-row-sub">{run.runId}</span>
                          ) : null}
                        </span>
                        <span className="simfile-run-row-ticks">
                          {run.ticks !== undefined ? `${run.ticks}t` : ""}
                        </span>
                        <span className="simfile-run-row-date">
                          {formatRunDate(run.createdAt)}
                        </span>
                        <span className="simfile-run-row-action" aria-hidden="true">
                          {loading ? "…" : "→"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="simfile-runs-empty">
              No recorded runs yet. Run this Simfile from the CLI to record runs into its sibling runs folder.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
