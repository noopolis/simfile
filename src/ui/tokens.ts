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
.sf-hud { position: absolute; inset: 0; z-index: 6; pointer-events: none; container-type: size; font-family: ${SIMFILE_UI_TOKENS.fontSans}; }
.sf-hud-slot { position: absolute; display: flex; align-items: center; gap: 8px; max-width: calc(100% - 32px); }
.sf-hud-slot:empty { display: none; }
.sf-hud-toolbox { top: 16px; left: 16px; align-items: stretch; }
.sf-hud-edit { top: 16px; right: 16px; justify-content: flex-end; }
.sf-hud-location { top: 16px; left: 50%; transform: translateX(-50%); max-width: min(520px, calc(100% - 2 * 360px)); }
.sf-hud-zoom { bottom: 20px; left: 16px; }
.sf-hud-view { bottom: 20px; left: 50%; transform: translateX(-50%); }
.sf-hud-playback { bottom: 20px; right: 16px; justify-content: flex-end; }
.sf-toolbox, .sf-metric-hud, .sf-control-cluster, .sf-legend-hud, .sf-status-hud, .sf-location-hud, .sf-playback-hud {
  pointer-events: auto;
  display: inline-flex; align-items: center;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 14px;
  background: rgba(14, 18, 24, 0.74);
  backdrop-filter: blur(14px) saturate(1.1); -webkit-backdrop-filter: blur(14px) saturate(1.1);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
}
.sf-toolbox { flex-direction: column; align-items: stretch; gap: 12px; width: min(320px, calc(100vw - 32px)); padding: 14px; border-radius: 18px; }
.sf-toolbox .sf-metric-hud, .sf-toolbox .sf-legend-hud, .sf-toolbox .sf-toolbox-tools { border: 0; background: none; box-shadow: none; backdrop-filter: none; -webkit-backdrop-filter: none; }
.sf-toolbox-title { display: grid; gap: 2px; }
.sf-toolbox-title strong { color: ${SIMFILE_UI_TOKENS.ink}; font-size: 17px; font-weight: 640; letter-spacing: -0.01em; }
.sf-toolbox-title span { color: ${SIMFILE_UI_TOKENS.muted}; font-size: 12px; }
.sf-toolbox .sf-metric-hud { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 0; padding: 0; }
.sf-toolbox-tools { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.06) !important; }
.sf-metric-hud { gap: 18px; padding: 7px 14px; flex-wrap: wrap; margin: 0; }
.sf-metric-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 8px 10px; border-radius: 11px; background: rgba(255, 255, 255, 0.05); }
.sf-metric-label { color: ${SIMFILE_UI_TOKENS.muted}; font-size: 11px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sf-metric-values { display: flex; align-items: baseline; gap: 6px; margin: 0; white-space: nowrap; }
.sf-metric-value { font: 600 18px/1.15 ${SIMFILE_UI_TOKENS.fontSans}; color: ${SIMFILE_UI_TOKENS.ink}; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sf-metric-value[data-accent="true"] { color: ${SIMFILE_UI_TOKENS.accent}; }
.sf-metric-delta { color: ${SIMFILE_UI_TOKENS.muted}; font: 600 11px/1 ${SIMFILE_UI_TOKENS.fontSans}; font-variant-numeric: tabular-nums; }
.sf-metric-delta[data-direction="up"] { color: ${SIMFILE_UI_TOKENS.accentSoft}; }
.sf-metric-delta[data-direction="down"] { color: ${SIMFILE_UI_TOKENS.alert}; }
.sf-location-hud { gap: 4px; padding: 4px 10px; border-radius: 10px; color: ${SIMFILE_UI_TOKENS.muted}; font-size: 12px; white-space: nowrap; overflow: hidden; }
.sf-location-hud span + span::before { content: "/"; margin-right: 4px; color: ${SIMFILE_UI_TOKENS.faint}; }
.sf-location-hud [aria-current] { color: ${SIMFILE_UI_TOKENS.ink}; }
.sf-playback-hud { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 10px; width: 260px; padding: 6px 12px 6px 6px; border-radius: 16px; }
.sf-play { width: 40px; height: 40px; border: 0; border-radius: 50%; color: #17201a; background: #d9eccb; font-size: 14px; cursor: pointer; }
.sf-play:disabled { opacity: .5; cursor: default; }
.sf-play-readout { display: grid; min-width: 0; }
.sf-play-readout strong { color: ${SIMFILE_UI_TOKENS.ink}; font: 640 16px/1.2 ${SIMFILE_UI_TOKENS.fontSans}; font-variant-numeric: tabular-nums; }
.sf-play-readout span { color: ${SIMFILE_UI_TOKENS.muted}; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@container (max-width: 820px) {
  .sf-hud-location { top: auto; bottom: 72px; max-width: calc(100% - 32px); }
}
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
