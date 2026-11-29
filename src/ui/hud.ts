import { computeControlSignature, createElement, renderControl } from "./hud-controls.js";
import { ensureSimfileUiStyles } from "./tokens.js";
import type {
  HudBadgeSpec,
  HudControlSpec,
  HudHost,
  HudLegendSpec,
  HudMetricSpec,
  HudOverlaySpec,
  HudPlaybackSpec,
  HudSlotName,
  HudTitleSpec,
} from "./types.js";

export { computeControlSignature } from "./hud-controls.js";

/**
 * The world view convention: the toolbox operates on the running simulation
 * (top left), the host edits the world (top right), location sits at the top
 * center, view controls at the bottom center, zoom at the bottom left and
 * playback at the bottom right. Docks keep a fixed width so changing numbers
 * never resize them.
 */
export const HUD_SLOTS: Readonly<Record<HudSlotName, Readonly<{ position: string; label: string }>>> = Object.freeze({
  toolbox: Object.freeze({ position: "top-left", label: "Simulation toolbox" }),
  edit: Object.freeze({ position: "top-right", label: "Edit" }),
  location: Object.freeze({ position: "top-center", label: "Location" }),
  view: Object.freeze({ position: "bottom-center", label: "View" }),
  zoom: Object.freeze({ position: "bottom-left", label: "Zoom" }),
  playback: Object.freeze({ position: "bottom-right", label: "Playback" }),
});

const SLOT_ORDER: readonly HudSlotName[] = ["toolbox", "location", "edit", "zoom", "view", "playback"];

/** Which slots an overlay fills, so a renderer can tell where each part will appear. */
export function hudSlotsFor(overlay: HudOverlaySpec | null | undefined): Readonly<Record<HudSlotName, boolean>> {
  const has = (list: readonly unknown[] | undefined): boolean => !!list && list.length > 0;
  return Object.freeze({
    toolbox: !!overlay?.title || has(overlay?.metrics) || has(overlay?.tools) || !!overlay?.legend,
    edit: has(overlay?.edit),
    location: has(overlay?.location),
    view: has(overlay?.controls),
    zoom: has(overlay?.zoom),
    playback: !!overlay?.playback || !!overlay?.badge?.text,
  });
}

function cluster(controls: readonly HudControlSpec[], className: string): HTMLElement {
  const dock = createElement("div", className);
  for (const spec of controls) dock.append(renderControl(spec));
  return dock;
}

function legendElement(legend: HudLegendSpec): HTMLElement {
  const pill = createElement("div", "sf-legend-hud");
  if (legend.kind === "gradient") {
    const bar = createElement("span", "sf-legend-gradient");
    bar.style.background = legend.gradient;
    const text = createElement("span");
    text.textContent = legend.label;
    pill.append(bar, text);
    return pill;
  }
  for (const item of legend.items) {
    const entry = createElement("span", "sf-legend-entry");
    const swatch = createElement("span", `sf-legend-swatch sf-swatch-${item.style ?? "box"}`);
    swatch.style.setProperty("--swatch", item.color);
    const text = createElement("span");
    text.textContent = item.label;
    entry.append(swatch, text);
    pill.append(entry);
  }
  return pill;
}

function metricGrid(metrics: readonly HudMetricSpec[]): HTMLElement {
  const grid = createElement("dl", "sf-metric-hud");
  for (const item of metrics) {
    const cell = createElement("div", "sf-metric-item");
    const label = createElement("dt", "sf-metric-label");
    label.textContent = item.label;
    const values = createElement("dd", "sf-metric-values");
    const value = createElement("strong", "sf-metric-value");
    value.textContent = String(item.value);
    if (item.accent) value.dataset.accent = "true";
    values.append(value);
    if (item.delta !== undefined) {
      const delta = createElement("small", "sf-metric-delta");
      delta.textContent = item.delta;
      delta.dataset.direction = item.direction ?? "flat";
      values.append(delta);
    }
    cell.append(label, values);
    grid.append(cell);
  }
  return grid;
}

function toolbox(
  title: HudTitleSpec | null | undefined,
  metrics: readonly HudMetricSpec[] | undefined,
  tools: readonly HudControlSpec[] | undefined,
  legend: HudLegendSpec | null | undefined,
): HTMLElement {
  const dock = createElement("section", "sf-toolbox");
  if (title) {
    const header = createElement("header", "sf-toolbox-title");
    const name = createElement("strong");
    name.textContent = title.name;
    header.append(name);
    if (title.detail) {
      const detail = createElement("span");
      detail.textContent = title.detail;
      header.append(detail);
    }
    dock.append(header);
  }
  if (metrics && metrics.length) dock.append(metricGrid(metrics));
  if (legend) dock.append(legendElement(legend));
  if (tools && tools.length) dock.append(cluster(tools, "sf-toolbox-tools"));
  return dock;
}

function playbackDock(playback: HudPlaybackSpec | null | undefined, badge: HudBadgeSpec | null | undefined): HTMLElement | null {
  if (playback) {
    const dock = createElement("div", "sf-playback-hud");
    const toggle = createElement("button", "sf-play", {
      type: "button",
      "aria-label": playback.playing ? "Pause" : "Play",
      "aria-pressed": String(playback.playing),
    });
    toggle.textContent = playback.playing ? "‖" : "▶";
    if (playback.onToggle) toggle.addEventListener("click", () => playback.onToggle?.());
    else toggle.disabled = true;
    const readout = createElement("div", "sf-play-readout");
    const label = createElement("strong");
    label.textContent = playback.label;
    readout.append(label);
    if (playback.detail) {
      const detail = createElement("span");
      detail.textContent = playback.detail;
      readout.append(detail);
    }
    dock.append(toggle, readout);
    return dock;
  }
  if (!badge?.text) return null;
  const pill = createElement("span", "sf-status-hud");
  if (badge.tone) pill.dataset.tone = badge.tone;
  pill.textContent = badge.text;
  return pill;
}

function locationStrip(location: readonly string[]): HTMLElement {
  const nav = createElement("nav", "sf-location-hud", { "aria-label": "Location" });
  location.forEach((part, index) => {
    const crumb = createElement("span");
    crumb.textContent = part;
    if (index === location.length - 1) crumb.setAttribute("aria-current", "location");
    nav.append(crumb);
  });
  return nav;
}

export function createHudHost(container: HTMLElement): HudHost {
  ensureSimfileUiStyles(container.ownerDocument);
  container.classList.add("sf-hud");
  const slot = (name: HudSlotName): HTMLElement => createElement("div", `sf-hud-slot sf-hud-${name}`, {
    "aria-label": HUD_SLOTS[name].label,
    "data-position": HUD_SLOTS[name].position,
  });
  const slots: Record<HudSlotName, HTMLElement> = {
    toolbox: slot("toolbox"), location: slot("location"), edit: slot("edit"),
    zoom: slot("zoom"), view: slot("view"), playback: slot("playback"),
  };
  container.replaceChildren(...SLOT_ORDER.map((name) => slots[name]));
  const signatures = new Map<HudSlotName, string>();

  const fillControls = (name: HudSlotName, controls: readonly HudControlSpec[] | undefined, className: string): void => {
    const list = controls ?? [];
    const signature = computeControlSignature(list);
    if (signatures.get(name) === signature) return;
    signatures.set(name, signature);
    slots[name].replaceChildren(...(list.length ? [cluster(list, className)] : []));
  };
  const clear = (): void => {
    for (const name of SLOT_ORDER) slots[name].replaceChildren();
    signatures.clear();
  };

  return {
    update(overlay: HudOverlaySpec | null | undefined): void {
      if (!overlay) return clear();
      const filled = hudSlotsFor(overlay);
      const toolboxSignature = computeControlSignature(overlay.tools ?? []);
      const keepTools = signatures.get("toolbox") === toolboxSignature;
      const box = filled.toolbox ? toolbox(overlay.title, overlay.metrics, overlay.tools, overlay.legend) : null;
      // Tools keep their focused element unless their state changed.
      const oldTools = keepTools ? slots.toolbox.querySelector(".sf-toolbox-tools") : null;
      const newTools = box?.querySelector(".sf-toolbox-tools");
      if (oldTools && newTools) newTools.replaceWith(oldTools);
      slots.toolbox.replaceChildren(...(box ? [box] : []));
      signatures.set("toolbox", toolboxSignature);
      slots.location.replaceChildren(...(filled.location ? [locationStrip(overlay.location ?? [])] : []));
      fillControls("edit", overlay.edit, "sf-control-cluster");
      fillControls("view", overlay.controls, "sf-control-cluster");
      fillControls("zoom", overlay.zoom, "sf-control-cluster");
      const play = playbackDock(overlay.playback, overlay.badge);
      slots.playback.replaceChildren(...(play ? [play] : []));
    },
    slot(name: HudSlotName): HTMLElement {
      return slots[name];
    },
    resetControls(): void {
      signatures.clear();
    },
    destroy(): void {
      container.replaceChildren();
      signatures.clear();
    },
  };
}
