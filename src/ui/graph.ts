import { SIMFILE_UI_TOKENS } from "./tokens.js";
import type {
  NetworkGraphNode,
  NetworkGraphScene,
  SimfilePrimitive,
  ViewportSize,
} from "./types.js";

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

export interface NetworkGraphOptions {
  readonly ariaLabel?: string;
  readonly onPick?: (node: NetworkGraphNode) => void;
}

export class NetworkGraph implements SimfilePrimitive {
  private readonly onPick?: (node: NetworkGraphNode) => void;
  private readonly svg: SVGSVGElement;
  private size: ViewportSize = { width: 820, height: 560 };
  private scene: NetworkGraphScene | null = null;

  constructor(options: NetworkGraphOptions = {}) {
    this.onPick = options.onPick;
    this.svg = createSvg("svg", {
      role: "img",
      tabindex: "0",
      "aria-label": options.ariaLabel ?? "Directed network graph",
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

  setScene(scene: NetworkGraphScene): void {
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
    if (!this.scene) return;
    const w = Math.max(360, this.size.width || 820);
    const h = Math.max(300, this.size.height || 560);
    const padX = 48;
    const topInset = 88;
    const bottomInset = 68;
    const innerW = Math.max(200, w - padX * 2);
    const innerH = Math.max(160, h - topInset - bottomInset);
    const px = (nx: number): number => padX + nx * innerW;
    const py = (ny: number): number => topInset + ny * innerH;

    this.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    this.svg.replaceChildren(createSvg("rect", { width: w, height: h, fill: SIMFILE_UI_TOKENS.sceneBg }));

    const defs = createSvg("defs");
    const markers: readonly (readonly [string, string])[] = [
      ["sf-arrow-data", SIMFILE_UI_TOKENS.accent],
      ["sf-arrow-action", SIMFILE_UI_TOKENS.warn],
    ];
    for (const [id, color] of markers) {
      const marker = createSvg("marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 8,
        refY: 5,
        markerWidth: 6,
        markerHeight: 6,
        orient: "auto-start-reverse",
      });
      marker.append(createSvg("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: color }));
      defs.append(marker);
    }
    this.svg.append(defs);

    for (const grp of this.scene.groups ?? []) {
      const gx = px(grp.x);
      const gy = py(grp.y);
      this.svg.append(
        createSvg("rect", {
          x: gx,
          y: gy,
          width: grp.w * innerW,
          height: grp.h * innerH,
          rx: 14,
          fill: "rgba(120, 220, 161, 0.03)",
          stroke: "rgba(120, 220, 161, 0.28)",
          "stroke-width": 1.2,
          "stroke-dasharray": "5 4",
        }),
      );
      const label = createSvg("text", {
        x: gx + 12,
        y: gy + 18,
        fill: SIMFILE_UI_TOKENS.accentSoft,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
      });
      label.textContent = grp.label;
      this.svg.append(label);
    }

    const nodesById = new Map<string, NetworkGraphNode>();
    for (const n of this.scene.nodes) nodesById.set(n.id, n);

    for (const edge of this.scene.edges) {
      const a = nodesById.get(edge.from);
      const b = nodesById.get(edge.to);
      if (!a || !b) continue;
      const x1 = px(a.x);
      const y1 = py(a.y);
      const x2 = px(b.x);
      const y2 = py(b.y);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const sx = x1 + (dx / dist) * 34;
      const sy = y1 + (dy / dist) * 34;
      const ex = x2 - (dx / dist) * 38;
      const ey = y2 - (dy / dist) * 38;
      const curve = edge.curve ?? 0;
      const mx = (sx + ex) / 2 - (dy / dist) * curve;
      const my = (sy + ey) / 2 + (dx / dist) * curve;

      const isAction = edge.kind === "action";
      const active = Boolean(edge.active);
      const stroke = isAction
        ? active ? SIMFILE_UI_TOKENS.warn : "rgba(240, 201, 134, 0.42)"
        : active ? SIMFILE_UI_TOKENS.accent : "rgba(120, 220, 161, 0.38)";

      this.svg.append(
        createSvg("path", {
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
          fill: "none",
          stroke,
          "stroke-width": active ? 2.4 : 1.5,
          "stroke-dasharray": isAction ? "5 3" : undefined,
          "marker-end": isAction ? "url(#sf-arrow-action)" : "url(#sf-arrow-data)",
        }),
      );
      if (edge.label) {
        const lx = (sx + 2 * mx + ex) / 4;
        const ly = (sy + 2 * my + ey) / 4 - 6;
        const elbl = createSvg("text", {
          x: lx,
          y: ly,
          fill: active ? SIMFILE_UI_TOKENS.ink : SIMFILE_UI_TOKENS.muted,
          "font-size": 10,
          "font-family": SIMFILE_UI_TOKENS.fontMono,
          "text-anchor": "middle",
          stroke: SIMFILE_UI_TOKENS.sceneBg,
          "stroke-width": 4,
          "paint-order": "stroke",
        });
        elbl.textContent = edge.label;
        this.svg.append(elbl);
      }
    }

    for (const node of this.scene.nodes) {
      const nx = px(node.x);
      const ny = py(node.y);
      const nw = node.w ?? 116;
      const nh = node.h ?? 50;
      const g = createSvg("g", {
        transform: `translate(${nx - nw / 2} ${ny - nh / 2})`,
        style: this.onPick ? "cursor:pointer" : undefined,
      });
      g.append(
        createSvg("rect", {
          width: nw,
          height: nh,
          rx: 10,
          fill: node.selected ? "#1a2824" : SIMFILE_UI_TOKENS.sceneSurface,
          stroke: node.selected
            ? SIMFILE_UI_TOKENS.accent
            : node.highlight
              ? SIMFILE_UI_TOKENS.warn
              : "rgba(180,198,224,0.22)",
          "stroke-width": node.selected || node.highlight ? 1.8 : 1,
        }),
      );
      const nameTxt = createSvg("text", {
        x: nw / 2,
        y: 20,
        fill: SIMFILE_UI_TOKENS.ink,
        "font-size": 12,
        "font-family": SIMFILE_UI_TOKENS.fontSans,
        "font-weight": 550,
        "text-anchor": "middle",
      });
      nameTxt.textContent = node.label;
      g.append(nameTxt);

      const valTxt = createSvg("text", {
        x: nw / 2,
        y: 38,
        fill: node.highlight ? SIMFILE_UI_TOKENS.warn : SIMFILE_UI_TOKENS.accent,
        "font-size": 11,
        "font-family": SIMFILE_UI_TOKENS.fontMono,
        "text-anchor": "middle",
      });
      valTxt.textContent = node.value ?? "";
      g.append(valTxt);

      if (this.onPick) g.addEventListener("click", () => this.onPick?.(node));
      this.svg.append(g);
    }
  }
}
