import { SIMFILE_UI_TOKENS, formatMetricValue } from "./tokens.js";
import type { SeriesPlotScene, SimfilePrimitive, ViewportSize } from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function createSvg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | undefined>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined) node.setAttribute(k, String(v));
    }
  }
  return node;
}

export interface SeriesPlotOptions {
  readonly ariaLabel?: string;
  readonly onPick?: (selection: { readonly ratio: number }) => void;
}

export class SeriesPlot implements SimfilePrimitive {
  private readonly onPick?: (selection: { readonly ratio: number }) => void;
  private readonly svg: SVGSVGElement;
  private size: ViewportSize = { width: 820, height: 560 };
  private scene: SeriesPlotScene | null = null;
  private plotLeft = 66;
  private plotWidth = 700;

  constructor(options: SeriesPlotOptions = {}) {
    this.onPick = options.onPick;
    this.svg = createSvg("svg", {
      role: "img",
      tabindex: "0",
      "aria-label": options.ariaLabel ?? "Recorded time series",
      preserveAspectRatio: "xMidYMid meet",
    });
    this.svg.addEventListener("pointerdown", (event) => this.handlePick(event));
  }

  mount(parent: HTMLElement): void {
    parent.replaceChildren(this.svg);
  }

  resize(size: ViewportSize): void {
    this.size = size;
    this.draw();
  }

  setScene(scene: SeriesPlotScene): void {
    this.scene = scene;
    this.draw();
  }

  fit(): void {
    this.draw();
  }

  destroy(): void {
    this.svg.remove();
  }

  private draw(): void {
    if (!this.scene || this.scene.panels.length === 0) return;
    const viewWidth = Math.max(300, this.size.width || 820);
    const viewHeight = Math.max(280, this.size.height || 560);
    const left = viewWidth < 520 ? 48 : 66;
    const width = Math.max(180, viewWidth - left - 28);
    const top = 104;
    const bottomMargin = 72;
    const panels = this.scene.panels;
    const gap = 42;
    const usableH = Math.max(120, viewHeight - top - bottomMargin - gap * (panels.length - 1));
    const totalWeight = panels.reduce((sum, p) => sum + (p.weight ?? 1), 0);

    const xMin = this.scene.xMin ?? 0;
    const xMax = Math.max(xMin + 1, this.scene.xMax ?? 1);
    const cursorXVal = this.scene.cursorX ?? xMax;
    this.plotLeft = left;
    this.plotWidth = width;

    this.svg.setAttribute("viewBox", `0 0 ${viewWidth} ${viewHeight}`);
    this.svg.replaceChildren(createSvg("rect", { width: viewWidth, height: viewHeight, fill: SIMFILE_UI_TOKENS.sceneBg }));

    let yCursor = top;
    const panelRects: Array<{ top: number; bottom: number }> = [];

    for (const panel of panels) {
      const h = Math.max(54, Math.floor((usableH * (panel.weight ?? 1)) / totalWeight));
      let yMin = panel.yMin;
      let yMax = panel.yMax;
      if (yMin === undefined || yMax === undefined) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const s of panel.series) {
          for (const pt of s.allPoints ?? s.points) {
            const yv = pt[1];
            if (Number.isFinite(yv)) {
              if (yv < lo) lo = yv;
              if (yv > hi) hi = yv;
            }
          }
        }
        if (!Number.isFinite(lo)) {
          lo = 0;
          hi = 1;
        }
        if (yMin === undefined) yMin = lo >= 0 ? 0 : lo;
        if (yMax === undefined) yMax = hi <= yMin ? yMin + 1 : hi * 1.08;
      }
      const ySpan = Math.max(1e-9, yMax - yMin);

      for (let i = 0; i <= 4; i += 1) {
        this.svg.append(
          createSvg("line", {
            x1: left,
            y1: yCursor + (i * h) / 4,
            x2: left + width,
            y2: yCursor + (i * h) / 4,
            stroke: SIMFILE_UI_TOKENS.gridLine,
            "stroke-width": 1,
          }),
        );
      }

      if (panel.title) {
        const title = createSvg("text", {
          x: left,
          y: yCursor - 10,
          fill: SIMFILE_UI_TOKENS.muted,
          "font-size": 11,
          "font-family": SIMFILE_UI_TOKENS.fontMono,
          "letter-spacing": 0.8,
        });
        title.textContent = panel.title.toUpperCase();
        this.svg.append(title);
      }

      for (const r of [0, 0.5, 1]) {
        const val = yMin + r * ySpan;
        const lbl = createSvg("text", {
          x: left - 10,
          y: yCursor + h - r * h + 4,
          fill: SIMFILE_UI_TOKENS.muted,
          "font-size": 11,
          "font-family": SIMFILE_UI_TOKENS.fontMono,
          "text-anchor": "end",
        });
        lbl.textContent = formatMetricValue(val, ySpan <= 2 ? 2 : 1);
        this.svg.append(lbl);
      }

      for (const s of panel.series) {
        if (s.points.length === 0) continue;
        const d = s.points
          .map(([xv, yv], idx) => {
            const px = left + ((xv - xMin) / (xMax - xMin)) * width;
            const py = yCursor + h - clamp((yv - yMin) / ySpan, 0, 1) * h;
            return `${idx ? "L" : "M"}${px.toFixed(2)} ${py.toFixed(2)}`;
          })
          .join(" ");
        this.svg.append(
          createSvg("path", {
            d,
            fill: "none",
            stroke: s.color ?? SIMFILE_UI_TOKENS.accent,
            "stroke-width": s.width ?? 2.1,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "stroke-dasharray": s.dashed ? "4 4" : undefined,
          }),
        );
      }

      panelRects.push({ top: yCursor, bottom: yCursor + h });
      yCursor += h + gap;
    }

    const firstTop = panelRects[0]?.top ?? top;
    const lastBottom = panelRects[panelRects.length - 1]?.bottom ?? top + 120;
    const cx = left + clamp((cursorXVal - xMin) / (xMax - xMin), 0, 1) * width;
    this.svg.append(
      createSvg("line", {
        x1: cx,
        y1: firstTop,
        x2: cx,
        y2: lastBottom,
        stroke: SIMFILE_UI_TOKENS.ink,
        "stroke-width": 1,
        opacity: 0.35,
      }),
    );

    const xUnit = this.scene.xLabel ?? "tick";
    const xMarks: readonly (readonly [number, string, string])[] = [
      [left, `${xUnit} ${xMin}`, "start"],
      [left + width, `${xUnit} ${xMax}`, "end"],
    ];
    for (const [tx, label, anchor] of xMarks) {
      const node = createSvg("text", {
        x: tx,
        y: lastBottom + 18,
        fill: SIMFILE_UI_TOKENS.muted,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
        "text-anchor": anchor,
      });
      node.textContent = label;
      this.svg.append(node);
    }
  }

  private handlePick(event: PointerEvent): void {
    if (!this.onPick || !this.scene) return;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return;
    const pt = this.svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const local = pt.matrixTransform(ctm.inverse());
    const ratio = clamp((local.x - this.plotLeft) / Math.max(1, this.plotWidth), 0, 1);
    this.onPick({ ratio });
  }
}
