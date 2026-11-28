import { SIMFILE_UI_TOKENS } from "./tokens.js";
import type {
  Field2DBounds,
  Field2DItem,
  Field2DScene,
  SimfilePrimitive,
  ViewportSize,
} from "./types.js";

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface Field2DOptions<TRaw = unknown> {
  readonly ariaLabel?: string;
  readonly onPick?: (item: Field2DItem<TRaw>) => void;
}

interface FrameBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
  readonly bounds: Field2DBounds;
}

export class Field2D<TRaw = unknown> implements SimfilePrimitive {
  private readonly onPick?: (item: Field2DItem<TRaw>) => void;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private size: ViewportSize = { width: 0, height: 0 };
  private scene: Field2DScene<TRaw> | null = null;

  constructor(options: Field2DOptions<TRaw> = {}) {
    this.onPick = options.onPick;
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("tabindex", "0");
    this.canvas.setAttribute("aria-label", options.ariaLabel ?? "2D spatial simulation field");
    this.ctx = this.canvas.getContext("2d");
    this.canvas.addEventListener("pointerdown", (event) => this.handlePick(event));
  }

  mount(parent: HTMLElement): void {
    parent.replaceChildren(this.canvas);
  }

  resize(size: ViewportSize): void {
    this.size = size;
    this.draw();
  }

  setScene(scene: Field2DScene<TRaw>): void {
    this.scene = scene;
    this.draw();
  }

  fit(): void {
    this.draw();
  }

  destroy(): void {
    this.canvas.remove();
  }

  private frameBox(): FrameBox {
    const { width, height } = this.size;
    const topInset = 76;
    const bottomInset = 56;
    const sideInset = 28;
    const availW = Math.max(10, width - sideInset * 2);
    const availH = Math.max(10, height - topInset - bottomInset);
    const bounds = this.scene?.bounds ?? { minX: 0, maxX: 1, minY: 0, maxY: 1 };
    const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
    const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
    const scale = Math.min(availW / spanX, availH / spanY);
    const w = spanX * scale;
    const h = spanY * scale;
    return {
      x: (width - w) / 2,
      y: topInset + (availH - h) / 2,
      w,
      h,
      scale,
      bounds,
    };
  }

  private project(px: number, py: number, box: FrameBox): readonly [number, number] {
    const nx = (px - box.bounds.minX) / Math.max(1e-6, box.bounds.maxX - box.bounds.minX);
    const ny = (py - box.bounds.minY) / Math.max(1e-6, box.bounds.maxY - box.bounds.minY);
    return [box.x + clamp(nx, 0, 1) * box.w, box.y + clamp(ny, 0, 1) * box.h];
  }

  private draw(): void {
    const ctx = this.ctx;
    const { width, height } = this.size;
    if (!ctx || !this.scene || width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const box = this.frameBox();
    const corner = Math.min(18, Math.min(box.w, box.h) * 0.08);
    ctx.strokeStyle = SIMFILE_UI_TOKENS.frameCorner;
    ctx.lineWidth = 1;
    const brackets: readonly (readonly [number, number, number, number])[] = [
      [box.x, box.y, 1, 1],
      [box.x + box.w, box.y, -1, 1],
      [box.x, box.y + box.h, 1, -1],
      [box.x + box.w, box.y + box.h, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of brackets) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * corner, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * corner);
      ctx.stroke();
    }

    const heat = this.scene.heatmap;
    if (heat && heat.cells.length > 0) {
      const cellW = Math.max(3, (heat.cellSize ?? 1) * box.scale);
      const rgb = heat.rgb ?? "120, 220, 161";
      for (const cell of heat.cells) {
        const [cx, cy] = this.project(cell.x, cell.y, box);
        ctx.fillStyle = `rgba(${rgb}, ${clamp(cell.v, 0.05, 0.85)})`;
        ctx.fillRect(cx - cellW / 2, cy - cellW / 2, cellW, cellW);
      }
    }

    for (const lm of this.scene.landmarks ?? []) {
      const [lx, ly] = this.project(lm.x, lm.y, box);
      const r = lm.radius ? Math.max(4, lm.radius * box.scale) : 6;
      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      if (lm.fill) {
        ctx.fillStyle = lm.fill;
        ctx.fill();
      }
      if (lm.stroke) {
        ctx.strokeStyle = lm.stroke;
        ctx.lineWidth = lm.lineWidth ?? 1.5;
        ctx.stroke();
      }
      if (lm.label) {
        ctx.fillStyle = SIMFILE_UI_TOKENS.muted;
        ctx.font = `11px ${SIMFILE_UI_TOKENS.fontMono}`;
        ctx.textAlign = "center";
        ctx.fillText(lm.label, lx, ly - r - 6);
      }
      ctx.restore();
    }

    for (const trail of this.scene.trails ?? []) {
      if (trail.points.length < 2) continue;
      ctx.beginPath();
      let started = false;
      let prev: readonly [number, number] | null = null;
      for (const pt of trail.points) {
        const p = this.project(pt[0], pt[1], box);
        if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) > Math.min(box.w, box.h) * 0.22) {
          started = false;
        }
        if (!started) {
          ctx.moveTo(p[0], p[1]);
          started = true;
        } else {
          ctx.lineTo(p[0], p[1]);
        }
        prev = p;
      }
      ctx.strokeStyle = trail.color ?? "rgba(180,198,224,0.12)";
      ctx.lineWidth = trail.width ?? 0.75;
      ctx.stroke();
    }

    const defaultScale = clamp(Math.min(box.w, box.h) / 90, 3.2, 7);
    for (const item of this.scene.items ?? []) {
      const [ix, iy] = this.project(item.x, item.y, box);
      const s = item.size ?? defaultScale;
      ctx.save();
      ctx.translate(ix, iy);
      if (typeof item.heading === "number" && Number.isFinite(item.heading)) ctx.rotate(item.heading);
      if (item.draw) {
        item.draw(ctx, s, item);
      } else if (item.shape === "chevron") {
        ctx.beginPath();
        ctx.moveTo(s * 1.5, 0);
        ctx.lineTo(-s, s * 0.62);
        ctx.lineTo(-s * 0.45, 0);
        ctx.lineTo(-s, -s * 0.62);
        ctx.closePath();
        ctx.fillStyle = item.color ?? SIMFILE_UI_TOKENS.accent;
        ctx.fill();
        if (item.selected) {
          ctx.strokeStyle = "rgba(255,255,255,0.92)";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, item.selected ? s + 1.5 : s, 0, Math.PI * 2);
        ctx.fillStyle = item.color ?? SIMFILE_UI_TOKENS.accent;
        ctx.fill();
        if (item.selected) {
          ctx.strokeStyle = "rgba(255,255,255,0.92)";
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  private handlePick(event: PointerEvent): void {
    if (!this.onPick || !this.scene?.items?.length) return;
    const rect = this.canvas.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const box = this.frameBox();
    let best: { item: Field2DItem<TRaw>; dist: number } | null = null;
    for (const item of this.scene.items) {
      const [ix, iy] = this.project(item.x, item.y, box);
      const dist = Math.hypot(ix - mx, iy - my);
      if (dist < 18 && (!best || dist < best.dist)) best = { item, dist };
    }
    if (best) this.onPick(best.item);
  }
}
