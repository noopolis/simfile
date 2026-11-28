export interface SimfileUiTokens {
  readonly bg: string;
  readonly panel: string;
  readonly panelRaised: string;
  readonly sceneBg: string;
  readonly sceneSurface: string;
  readonly gridCell: string;
  readonly gridLine: string;
  readonly frameCorner: string;
  readonly line: string;
  readonly lineBright: string;
  readonly ink: string;
  readonly sub: string;
  readonly muted: string;
  readonly faint: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly warn: string;
  readonly alert: string;
  readonly info: string;
  readonly violet: string;
  readonly neutral: string;
  readonly fontSans: string;
  readonly fontMono: string;
}

export const SIMFILE_UI_TOKENS: SimfileUiTokens = Object.freeze({
  bg: "#090c0b",
  panel: "#101412",
  panelRaised: "#171d19",
  sceneBg: "#0c1018",
  sceneSurface: "#121824",
  gridCell: "#101621",
  gridLine: "rgba(180, 198, 224, 0.11)",
  frameCorner: "rgba(180, 198, 224, 0.30)",
  line: "rgba(255, 255, 255, 0.07)",
  lineBright: "rgba(255, 255, 255, 0.14)",
  ink: "#eef3ef",
  sub: "#c3ceda",
  muted: "#8d9baa",
  faint: "#677586",
  accent: "#78dca1",
  accentSoft: "#a5edc1",
  warn: "#f0c986",
  alert: "#ef8b74",
  info: "#6ea8fe",
  violet: "#b799e7",
  neutral: "#6e7b8a",
  fontSans: "Geist, system-ui, -apple-system, sans-serif",
  fontMono: "'Geist Mono', 'JetBrains Mono', ui-monospace, monospace",
});

export const SIMFILE_UI_ICONS: Readonly<Record<string, string>> = Object.freeze({
  symbols: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 4 15 8-15 8 3-8z"/></svg>',
  blobs: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15c0-6 2-12 8-12s8 6 8 12c0 4-4 6-8 6s-8-2-8-6Z"/><path d="M9 10v2m6-2v2"/></svg>',
  fit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/></svg>',
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.8"/></svg>',
});

export const SIMFILE_UI_CSS = `
.sf-hud { position: absolute; inset: 0; z-index: 6; pointer-events: none; font-family: ${SIMFILE_UI_TOKENS.fontSans}; }
.sf-hud-slot { position: absolute; display: flex; align-items: center; gap: 8px; max-width: calc(100% - 28px); }
.sf-hud-tl { top: 14px; left: 16px; }
.sf-hud-tr { top: 14px; right: 16px; justify-content: flex-end; }
.sf-hud-bl { bottom: 14px; left: 16px; }
.sf-hud-br { bottom: 14px; right: 16px; justify-content: flex-end; }
.sf-metric-hud, .sf-control-cluster, .sf-legend-hud, .sf-status-hud {
  pointer-events: auto;
  display: inline-flex; align-items: center;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: rgba(11, 15, 22, 0.72);
  backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.sf-metric-hud { gap: 18px; padding: 7px 14px; flex-wrap: wrap; }
.sf-metric-item { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.sf-metric-label { color: ${SIMFILE_UI_TOKENS.muted}; font-size: 11px; line-height: 1.2; white-space: nowrap; }
.sf-metric-value { font: 500 14px/1.25 ${SIMFILE_UI_TOKENS.fontMono}; color: ${SIMFILE_UI_TOKENS.ink}; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sf-metric-value[data-accent="true"] { color: ${SIMFILE_UI_TOKENS.accent}; }
.sf-control-cluster { gap: 6px; padding: 4px; border-radius: 999px; }
.sf-segmented { display: inline-flex; align-items: center; gap: 2px; }
.sf-seg-btn, .sf-toggle-pill, .sf-action-pill {
  display: inline-flex; align-items: center; gap: 6px;
  height: 28px; padding: 0 11px;
  border: 0; border-radius: 999px; background: transparent;
  color: #9ba9bc; font-size: 12px; white-space: nowrap; cursor: pointer;
  transition: background .15s ease, color .15s ease;
}
.sf-seg-btn svg, .sf-toggle-pill svg, .sf-action-pill svg {
  width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6;
  stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0;
}
.sf-seg-btn:hover, .sf-toggle-pill:hover, .sf-action-pill:hover { background: rgba(255, 255, 255, 0.07); color: ${SIMFILE_UI_TOKENS.ink}; }
.sf-seg-btn[aria-pressed="true"] { background: rgba(255, 255, 255, 0.13); color: #f3f7fc; }
.sf-seg-btn:disabled { opacity: .4; cursor: default; }
.sf-toggle-pill[aria-pressed="true"] { background: rgba(120, 220, 161, 0.14); color: ${SIMFILE_UI_TOKENS.accentSoft}; }
.sf-toggle-dot { width: 6px; height: 6px; border-radius: 50%; background: ${SIMFILE_UI_TOKENS.faint}; transition: background .15s ease; }
.sf-toggle-pill[aria-pressed="true"] .sf-toggle-dot { background: ${SIMFILE_UI_TOKENS.accent}; }
.sf-select-pill { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px 0 10px; border-radius: 999px; color: #9ba9bc; font-size: 12px; }
.sf-select-pill:hover { background: rgba(255, 255, 255, 0.06); }
.sf-select-label { color: ${SIMFILE_UI_TOKENS.muted}; }
.sf-select { border: 0; background: transparent; color: #e4ebf4; font-size: 12px; padding-right: 4px; cursor: pointer; }
.sf-select option { background: #101621; color: ${SIMFILE_UI_TOKENS.ink}; }
.sf-legend-hud { gap: 12px; padding: 6px 12px; border-radius: 999px; color: #9ca8bb; font-size: 11px; flex-wrap: wrap; }
.sf-legend-gradient { display: block; width: 48px; height: 5px; border-radius: 3px; }
.sf-legend-entry { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.sf-legend-swatch { display: inline-block; background: var(--swatch); }
.sf-swatch-box { width: 9px; height: 9px; border-radius: 2px; }
.sf-swatch-dot { width: 8px; height: 8px; border-radius: 50%; }
.sf-swatch-line { width: 14px; height: 2.5px; border-radius: 2px; }
.sf-status-hud { padding: 6px 11px; border-radius: 999px; color: #9ca8bb; font: 11px/1.2 ${SIMFILE_UI_TOKENS.fontMono}; white-space: nowrap; }
.sf-status-hud[data-tone="accent"] { color: ${SIMFILE_UI_TOKENS.accentSoft}; border-color: rgba(120, 220, 161, 0.24); }
.sf-status-hud[data-tone="warn"] { color: ${SIMFILE_UI_TOKENS.warn}; border-color: rgba(240, 201, 134, 0.24); }
.sf-split-view, .sf-grid-layout { display: grid; width: 100%; height: 100%; min-width: 0; min-height: 0; }
.sf-split-pane, .sf-grid-cell { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.sf-split-secondary { border-left: 1px solid ${SIMFILE_UI_TOKENS.line}; }
.sf-split-stacked .sf-split-secondary { border-left: 0; border-top: 1px solid ${SIMFILE_UI_TOKENS.line}; }
.sf-grid-cell { border-right: 1px solid ${SIMFILE_UI_TOKENS.line}; border-bottom: 1px solid ${SIMFILE_UI_TOKENS.line}; }
`.trim();

const STYLE_ELEMENT_ID = "simfile-ui-primitives-style";

export function ensureSimfileUiStyles(doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetDoc || targetDoc.getElementById(STYLE_ELEMENT_ID)) return;
  const style = targetDoc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = SIMFILE_UI_CSS;
  targetDoc.head.append(style);
}

export function formatMetricValue(value: number | string, digits = 2): string {
  if (typeof value === "string") return value;
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString();
  return Number.isInteger(n) ? String(n) : n.toFixed(digits);
}
