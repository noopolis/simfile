import type { LibraryGroup } from "../shell/index.js";
import type { ViewerNode } from "./types.js";

const groups: ReadonlyArray<{ id: string; kinds: readonly ViewerNode["kind"][]; label: string; mark: string }> = [
  { id: "rooms", kinds: ["room"], label: "Places", mark: "▫" },
  { id: "agents", kinds: ["agent"], label: "Agents", mark: "•" },
  { id: "signals", kinds: ["variable", "marker", "probe"], label: "Signals", mark: "◇" },
];

/** The world console's navigation: places, agents and signals as searchable library rows. */
export const buildWorldLibrary = (nodes: readonly ViewerNode[]): LibraryGroup[] =>
  groups
    .map((group) => ({
      id: group.id,
      label: group.label,
      rows: nodes
        .filter((node) => group.kinds.includes(node.kind))
        .map((node) => ({
          id: node.id,
          mark: group.mark,
          meta: group.id === "signals" ? node.value : undefined,
          search: `${node.scope} ${node.kind}`,
          subtitle: node.subtitle,
          title: node.label,
        })),
    }))
    .filter((group) => group.rows.length > 0);
