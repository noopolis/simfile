import { SIMFILE_UI_TOKENS } from "./tokens.js";
import type { Grid2DScene, SimfilePrimitive, ViewportSize } from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";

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

export interface Grid2DOptions {
  readonly ariaLabel?: string;
  readonly onPick?: (cell: { readonly x: number; readonly y: number }) => void;
}

export class Grid2D implements SimfilePrimitive {
  private readonly onPick?: (cell: { readonly x: number; readonly y: number }) => void;
  private readonly svg: SVGSVGElement;
  private size: ViewportSize = { width: 720, height: 560 };
  private scene: Grid2DScene | null = null;

  constructor(options: Grid2DOptions = {}) {
    this.onPick = options.onPick;
    this.svg = createSvg("svg", {
      role: "img",
      tabindex: "0",
      "aria-label": options.ariaLabel ?? "Discrete 2D grid",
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

  setScene(scene: Grid2DScene): void {
    this.scene = scene;
    this.draw();
  }

  fit(): void {
    this.draw();
  }

  destroy(): void {
    this.svg.remove();
  }

  private layout() {
    const width = Math.max(260, this.size.width || 720);
    const height = Math.max(240, this.size.height || 560);
    const cols = this.scene?.cols ?? 10;
    const rows = this.scene?.rows ?? 10;
    const topInset = 82;
    const bottomInset = 64;
    const maxW = Math.max(140, width - 56);
    const maxH = Math.max(140, height - topInset - bottomInset);
    const cell = Math.min(maxW / cols, maxH / rows, 42);
    const gridW = cell * cols;
    const gridH = cell * rows;
    return {
      width,
      height,
      cols,
      rows,
      cell,
      left: (width - gridW) / 2,
      top: topInset + (maxH - gridH) / 2,
    };
  }

  private draw(): void {
    if (!this.scene) return;
    const { width, height, cols, rows, cell, left, top } = this.layout();
    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.svg.replaceChildren(createSvg("rect", { x: 0, y: 0, width, height, fill: SIMFILE_UI_TOKENS.sceneBg }));

    const cells = this.scene.cells;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const fill = cells?.get(`${x},${y}`) ?? SIMFILE_UI_TOKENS.gridCell;
        this.svg.append(
          createSvg("rect", {
            x: left + x * cell,
            y: top + y * cell,
            width: cell,
            height: cell,
            fill,
            stroke: SIMFILE_UI_TOKENS.gridLine,
            "stroke-width": 0.7,
          }),
        );
      }
    }

    for (const line of this.scene.paths ?? []) {
      if (line.points.length < 2) continue;
      const pts = line.points.map(([x, y]) => `${left + (x + 0.5) * cell},${top + (y + 0.5) * cell}`).join(" ");
      this.svg.append(
        createSvg("polyline", {
          points: pts,
          fill: "none",
          stroke: line.color ?? SIMFILE_UI_TOKENS.accentSoft,
          "stroke-width": line.width ?? 2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          opacity: line.opacity ?? 0.88,
        }),
      );
    }

    for (const m of this.scene.markers ?? []) {
      const cx = left + (m.x + 0.5) * cell;
      const cy = top + (m.y + 0.5) * cell;
      if (m.kind === "crosshair") {
        const g = createSvg("g", { transform: `translate(${cx} ${cy})` });
        const color = m.color ?? SIMFILE_UI_TOKENS.alert;
        g.append(createSvg("circle", { r: m.r ?? 9, fill: "none", stroke: color, "stroke-width": 2 }));
        g.append(createSvg("path", { d: "M-5 0H5M0-5V5", stroke: color, "stroke-width": 1.5 }));
        this.svg.append(g);
      } else {
        this.svg.append(
          createSvg("circle", {
            cx,
            cy,
            r: m.r ?? 5,
            fill: m.fill ?? SIMFILE_UI_TOKENS.warn,
            stroke: m.stroke ?? SIMFILE_UI_TOKENS.sceneBg,
            "stroke-width": m.strokeWidth ?? 1.5,
          }),
        );
      }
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
    const { cols, rows, cell, left, top } = this.layout();
    const x = Math.floor((local.x - left) / cell);
    const y = Math.floor((local.y - top) / cell);
    if (x >= 0 && y >= 0 && x < cols && y < rows) this.onPick({ x, y });
  }
}
