import { SIMFILE_UI_TOKENS, formatMetricValue } from "./tokens.js";
import type {
  DistributionBarItem,
  DistributionBarsScene,
  SimfilePrimitive,
  ViewportSize,
} from "./types.js";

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

export interface DistributionBarsOptions {
  readonly ariaLabel?: string;
  readonly onPick?: (bar: DistributionBarItem) => void;
}

export class DistributionBars implements SimfilePrimitive {
  private readonly onPick?: (bar: DistributionBarItem) => void;
  private readonly svg: SVGSVGElement;
  private size: ViewportSize = { width: 820, height: 560 };
  private scene: DistributionBarsScene | null = null;

  constructor(options: DistributionBarsOptions = {}) {
    this.onPick = options.onPick;
    this.svg = createSvg("svg", {
      role: "img",
      tabindex: "0",
      "aria-label": options.ariaLabel ?? "Distribution chart",
      preserveAspectRatio: "xMidYMid meet",
    });
  }

  mount(parent: HTMLElement): void {
    parent.replaceChildren(this.svg);
  }

  resize(size: ViewportSize): void {
    this.size = size;
    this.draw();
  }

  setScene(scene: DistributionBarsScene): void {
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
    if (!this.scene || this.scene.bars.length === 0) return;
    const w = Math.max(320, this.size.width || 820);
    const h = Math.max(280, this.size.height || 560);
    const left = 64;
    const right = 36;
    const top = 130;
    const bottom = 92;
    const plotW = Math.max(160, w - left - right);
    const plotH = Math.max(120, h - top - bottom);

    this.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    this.svg.replaceChildren(createSvg("rect", { width: w, height: h, fill: SIMFILE_UI_TOKENS.sceneBg }));

    const bars = this.scene.bars;
    const rawMax = Math.max(1e-6, ...bars.map((b) => Math.max(0, Number(b.value) || 0)));
    const maxVal = this.scene.maxValue ?? rawMax * 1.15;

    if (this.scene.title) {
      const heading = createSvg("text", {
        x: left,
        y: top - 28,
        fill: SIMFILE_UI_TOKENS.muted,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
        "letter-spacing": 0.9,
      });
      heading.textContent = this.scene.title.toUpperCase();
      this.svg.append(heading);
    }

    for (let i = 0; i <= 4; i += 1) {
      const y = top + (i * plotH) / 4;
      this.svg.append(
        createSvg("line", { x1: left, y1: y, x2: left + plotW, y2: y, stroke: SIMFILE_UI_TOKENS.gridLine, "stroke-width": 1 }),
      );
      if (i % 2 === 0) {
        const val = maxVal * (1 - i / 4);
        const lbl = createSvg("text", {
          x: left - 10,
          y: y + 4,
          fill: SIMFILE_UI_TOKENS.muted,
          "font-size": 11,
          "font-family": SIMFILE_UI_TOKENS.fontMono,
          "text-anchor": "end",
        });
        lbl.textContent = formatMetricValue(val, maxVal <= 2 ? 2 : 0);
        this.svg.append(lbl);
      }
    }

    const slotW = plotW / bars.length;
    const barW = clamp(slotW * 0.56, 12, 84);
    bars.forEach((bar, i) => {
      const val = Math.max(0, Number(bar.value) || 0);
      const bh = clamp(val / maxVal, 0, 1) * plotH;
      const bx = left + i * slotW + (slotW - barW) / 2;
      const by = top + plotH - bh;
      const rect = createSvg("rect", {
        x: bx,
        y: by,
        width: barW,
        height: Math.max(2, bh),
        rx: 5,
        fill: bar.color ?? SIMFILE_UI_TOKENS.accent,
        opacity: 0.88,
        style: this.onPick ? "cursor:pointer" : undefined,
      });
      if (this.onPick) rect.addEventListener("click", () => this.onPick?.(bar));
      this.svg.append(rect);

      const valLabel = createSvg("text", {
        x: bx + barW / 2,
        y: by - 8,
        fill: SIMFILE_UI_TOKENS.ink,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
        "text-anchor": "middle",
      });
      valLabel.textContent = bar.displayValue ?? formatMetricValue(val, maxVal <= 2 ? 2 : 0);
      this.svg.append(valLabel);

      const catLabel = createSvg("text", {
        x: bx + barW / 2,
        y: top + plotH + 20,
        fill: SIMFILE_UI_TOKENS.sub,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
        "text-anchor": "middle",
      });
      catLabel.textContent = bar.label;
      this.svg.append(catLabel);
    });
  }
}
