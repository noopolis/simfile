import { SIMFILE_UI_ICONS } from "./tokens.js";
import type { HudControlSpec } from "./types.js";

export function createElement<K extends keyof HTMLElementTagNameMap>(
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

export function renderControl(spec: HudControlSpec): HTMLElement {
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
