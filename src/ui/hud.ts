import { SIMFILE_UI_ICONS, ensureSimfileUiStyles } from "./tokens.js";
import type {
  HudBadgeSpec,
  HudControlSpec,
  HudHost,
  HudLegendSpec,
  HudMetricSpec,
  HudOverlaySpec,
} from "./types.js";

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  attrs?: Record<string, string | undefined>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined) node.setAttribute(key, value);
    }
  }
  return node;
}

export function computeControlSignature(controls: readonly HudControlSpec[]): string {
  return JSON.stringify(
    controls.map((control) => {
      if (control.kind === "segmented") {
        return {
          kind: control.kind,
          id: control.id,
          value: control.value,
          options: control.options.map((opt) => [opt.value, opt.label, Boolean(opt.disabled)]),
        };
      }
      if (control.kind === "select") {
        return {
          kind: control.kind,
          id: control.id,
          value: control.value,
          options: control.options.map((opt) => [opt.value, opt.label]),
        };
      }
      if (control.kind === "toggle") {
        return { kind: control.kind, id: control.id, checked: control.checked, label: control.label };
      }
      return { kind: control.kind, id: control.id, label: control.label };
    }),
  );
}

function renderControl(spec: HudControlSpec): HTMLElement {
  if (spec.kind === "segmented") {
    const group = createElement("div", "sf-segmented", {
      role: "group",
      "aria-label": spec.label ?? spec.id,
    });
    for (const opt of spec.options) {
      const btn = createElement("button", "sf-seg-btn", {
        type: "button",
        "aria-pressed": String(opt.value === spec.value),
        title: opt.title ?? opt.label,
      });
      if (opt.disabled) btn.disabled = true;
      const iconSvg = opt.icon ? SIMFILE_UI_ICONS[opt.icon] : undefined;
      if (iconSvg) btn.insertAdjacentHTML("beforeend", iconSvg);
      const label = createElement("span");
      label.textContent = opt.label;
      btn.append(label);
      btn.addEventListener("click", () => {
        if (!opt.disabled && opt.value !== spec.value) spec.onChange(opt.value);
      });
      group.append(btn);
    }
    return group;
  }

  if (spec.kind === "select") {
    const wrap = createElement("label", "sf-select-pill");
    if (spec.label) {
      const lbl = createElement("span", "sf-select-label");
      lbl.textContent = spec.label;
      wrap.append(lbl);
    }
    const select = createElement("select", "sf-select", {
      "aria-label": spec.label ?? spec.id,
    });
    for (const opt of spec.options) {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      if (opt.value === spec.value) option.selected = true;
      select.append(option);
    }
    select.addEventListener("change", () => spec.onChange(select.value));
    wrap.append(select);
    return wrap;
  }

  if (spec.kind === "toggle") {
    const btn = createElement("button", "sf-toggle-pill", {
      type: "button",
      "aria-pressed": String(Boolean(spec.checked)),
      title: spec.title ?? spec.label,
    });
    const iconSvg = spec.icon ? SIMFILE_UI_ICONS[spec.icon] : undefined;
    if (iconSvg) btn.insertAdjacentHTML("beforeend", iconSvg);
    const dot = createElement("span", "sf-toggle-dot", { "aria-hidden": "true" });
    const text = createElement("span");
    text.textContent = spec.label;
    btn.append(dot, text);
    btn.addEventListener("click", () => spec.onChange(!spec.checked));
    return btn;
  }

  const btn = createElement("button", "sf-action-pill", {
    type: "button",
    title: spec.title ?? spec.label,
    "aria-label": spec.label,
  });
  const iconSvg = spec.icon ? SIMFILE_UI_ICONS[spec.icon] : undefined;
  if (iconSvg) btn.insertAdjacentHTML("beforeend", iconSvg);
  const text = createElement("span", "sf-action-label");
  text.textContent = spec.label;
  btn.append(text);
  btn.addEventListener("click", () => spec.onClick());
  return btn;
}

export function createHudHost(container: HTMLElement): HudHost {
  ensureSimfileUiStyles(container.ownerDocument);
  container.classList.add("sf-hud");

  const topLeft = createElement("div", "sf-hud-slot sf-hud-tl", { "aria-label": "Live metrics" });
  const topRight = createElement("div", "sf-hud-slot sf-hud-tr", { "aria-label": "Renderer controls" });
  const bottomLeft = createElement("div", "sf-hud-slot sf-hud-bl", { "aria-label": "Legend" });
  const bottomRight = createElement("div", "sf-hud-slot sf-hud-br", { "aria-label": "Status" });
  container.replaceChildren(topLeft, topRight, bottomLeft, bottomRight);

  let lastControlSignature = "";

  const updateMetrics = (metrics: readonly HudMetricSpec[] | undefined): void => {
    if (!metrics || metrics.length === 0) {
      topLeft.replaceChildren();
      return;
    }
    const strip = createElement("div", "sf-metric-hud");
    for (const item of metrics) {
      const cell = createElement("div", "sf-metric-item");
      const label = createElement("span", "sf-metric-label");
      label.textContent = item.label;
      const value = createElement("strong", "sf-metric-value");
      value.textContent = String(item.value);
      if (item.accent) value.dataset.accent = "true";
      cell.append(label, value);
      strip.append(cell);
    }
    topLeft.replaceChildren(strip);
  };

  const updateControls = (controls: readonly HudControlSpec[] | undefined): void => {
    const list = controls ?? [];
    const signature = computeControlSignature(list);
    if (signature === lastControlSignature) return;
    lastControlSignature = signature;
    if (list.length === 0) {
      topRight.replaceChildren();
      return;
    }
    const cluster = createElement("div", "sf-control-cluster");
    for (const spec of list) cluster.append(renderControl(spec));
    topRight.replaceChildren(cluster);
  };

  const updateLegend = (legend: HudLegendSpec | null | undefined): void => {
    if (!legend) {
      bottomLeft.replaceChildren();
      return;
    }
    const pill = createElement("div", "sf-legend-hud");
    if (legend.kind === "gradient") {
      const bar = createElement("span", "sf-legend-gradient");
      bar.style.background = legend.gradient;
      const text = createElement("span");
      text.textContent = legend.label;
      pill.append(bar, text);
    } else {
      for (const item of legend.items) {
        const entry = createElement("span", "sf-legend-entry");
        const swatch = createElement("span", `sf-legend-swatch sf-swatch-${item.style ?? "box"}`);
        swatch.style.setProperty("--swatch", item.color);
        const text = createElement("span");
        text.textContent = item.label;
        entry.append(swatch, text);
        pill.append(entry);
      }
    }
    bottomLeft.replaceChildren(pill);
  };

  const updateBadge = (badge: HudBadgeSpec | null | undefined): void => {
    if (!badge || !badge.text) {
      bottomRight.replaceChildren();
      return;
    }
    const pill = createElement("span", "sf-status-hud");
    if (badge.tone) pill.dataset.tone = badge.tone;
    pill.textContent = badge.text;
    bottomRight.replaceChildren(pill);
  };

  return {
    update(overlay: HudOverlaySpec | null | undefined): void {
      if (!overlay) {
        topLeft.replaceChildren();
        topRight.replaceChildren();
        bottomLeft.replaceChildren();
        bottomRight.replaceChildren();
        lastControlSignature = "";
        return;
      }
      updateMetrics(overlay.metrics);
      updateControls(overlay.controls);
      updateLegend(overlay.legend);
      updateBadge(overlay.badge);
    },
    resetControls(): void {
      lastControlSignature = "";
    },
    destroy(): void {
      container.replaceChildren();
      lastControlSignature = "";
    },
  };
}
