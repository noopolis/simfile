import { SIMFILE_UI_TOKENS } from "./tokens.js";
import type {
  Field3DBounds,
  Field3DItem,
  Field3DScene,
  SimfilePrimitive,
  ViewportSize,
} from "./types.js";

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface Field3DOptions<TRaw = unknown> {
  readonly ariaLabel?: string;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly zoom?: number;
  readonly onPick?: (item: Field3DItem<TRaw>) => void;
}

interface ProjectedPoint {
  readonly sx: number;
  readonly sy: number;
  readonly depth: number;
  readonly scale: number;
}

interface HitCircle<TRaw> {
  readonly sx: number;
  readonly sy: number;
  readonly r: number;
  readonly depth: number;
  readonly item: Field3DItem<TRaw>;
}

/**
 * Domain-agnostic, dependency-free 3D spatial renderer (`x, y, z`).
 * Supports drag-to-orbit, wheel zoom, ground slab + grid, 3D shaded primitives
 * (`sphere`, `capsule`, `cone`, `box`, `ring`), ground shadows, links, and picking.
 */
export class Field3D<TRaw = unknown> implements SimfilePrimitive {
  private readonly onPick?: (item: Field3DItem<TRaw>) => void;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private size: ViewportSize = { width: 0, height: 0 };
  private scene: Field3DScene<TRaw> | null = null;
  private yaw: number;
  private pitch: number;
  private zoom: number;
  private dragging = false;
  private dragged = false;
  private lastX = 0;
  private lastY = 0;
  private hitCircles: HitCircle<TRaw>[] = [];

  constructor(options: Field3DOptions<TRaw> = {}) {
    this.onPick = options.onPick;
    this.yaw = options.yaw ?? 0.62;
    this.pitch = options.pitch ?? 0.56;
    this.zoom = options.zoom ?? 1;
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("tabindex", "0");
    this.canvas.setAttribute("aria-label", options.ariaLabel ?? "3D spatial simulation field");
    this.canvas.style.cursor = "grab";
    this.ctx = this.canvas.getContext("2d");

    this.canvas.addEventListener("pointerdown", (event) => {
      this.dragging = true;
      this.dragged = false;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      this.canvas.style.cursor = "grabbing";
      this.canvas.setPointerCapture?.(event.pointerId);
    });

    this.canvas.addEventListener("pointermove", (event) => {
      if (!this.dragging) return;
      const dx = event.clientX - this.lastX;
      const dy = event.clientY - this.lastY;
      if (Math.hypot(dx, dy) > 2) this.dragged = true;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      this.yaw += dx * 0.008;
      this.pitch = clamp(this.pitch + dy * 0.007, 0.14, 1.38);
      this.draw();
    });

    const endDrag = (event: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.canvas.style.cursor = "grab";
      if (!this.dragged) this.handlePick(event);
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);

    this.canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const factor = event.deltaY > 0 ? 0.92 : 1.08;
        this.zoom = clamp(this.zoom * factor, 0.55, 2.6);
        this.draw();
      },
      { passive: false },
    );
  }

  mount(parent: HTMLElement): void {
    parent.replaceChildren(this.canvas);
  }

  resize(size: ViewportSize): void {
    this.size = size;
    this.draw();
  }

  setScene(scene: Field3DScene<TRaw>): void {
    this.scene = scene;
    this.draw();
  }

  fit(): void {
    this.yaw = 0.62;
    this.pitch = 0.56;
    this.zoom = 1;
    this.draw();
  }

  destroy(): void {
    this.canvas.remove();
  }

  private project(
    x: number,
    y: number,
    z: number,
    bounds: Field3DBounds,
    cx: number,
    cy: number,
    unit: number,
  ): ProjectedPoint {
    const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
    const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
    const spanZ = Math.max(1e-6, bounds.maxZ - bounds.minZ);
    const maxHoriz = Math.max(spanX, spanY);

    // Normalize into [-1, 1] centered horizontal plane, z >= 0 upward.
    const nx = ((x - (bounds.minX + bounds.maxX) * 0.5) / maxHoriz) * 2;
    const ny = ((y - (bounds.minY + bounds.maxY) * 0.5) / maxHoriz) * 2;
    const nz = ((z - bounds.minZ) / Math.max(maxHoriz, spanZ)) * 2;

    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const rx = nx * cosY - ny * sinY;
    const ry = nx * sinY + ny * cosY;

    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const py = ry * cosP - nz * sinP;
    const pz = ry * sinP + nz * cosP;

    const cameraDist = 4.6;
    const persp = cameraDist / Math.max(1.2, cameraDist + py);
    return {
      sx: cx + rx * unit * persp,
      sy: cy - pz * unit * persp,
      depth: py,
      scale: persp,
    };
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx || !this.scene) return;
    const width = Math.max(1, Math.floor(this.size.width));
    const height = Math.max(1, Math.floor(this.size.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
      this.canvas.width = width * dpr;
      this.canvas.height = height * dpr;
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = this.scene.background ?? SIMFILE_UI_TOKENS.sceneBg;
    ctx.fillRect(0, 0, width, height);

    const bounds = this.scene.bounds;
    const cx = width * 0.5;
    const cy = height * 0.54;
    const unit = Math.min(width, height) * 0.34 * this.zoom;
    const proj = (x: number, y: number, z: number) => this.project(x, y, z, bounds, cx, cy, unit);

    // Ground slab
    if (this.scene.ground !== false) {
      const ground = typeof this.scene.ground === "object" ? this.scene.ground : {};
      const z0 = bounds.minZ;
      const c00 = proj(bounds.minX, bounds.minY, z0);
      const c10 = proj(bounds.maxX, bounds.minY, z0);
      const c11 = proj(bounds.maxX, bounds.maxY, z0);
      const c01 = proj(bounds.minX, bounds.maxY, z0);

      // Subtle slab thickness
      const thick = (bounds.maxX - bounds.minX) * 0.03;
      const b00 = proj(bounds.minX, bounds.minY, z0 - thick);
      const b10 = proj(bounds.maxX, bounds.minY, z0 - thick);
      const b11 = proj(bounds.maxX, bounds.maxY, z0 - thick);
      const b01 = proj(bounds.minX, bounds.maxY, z0 - thick);

      ctx.fillStyle = ground.edgeColor ?? "rgba(18, 24, 34, 0.9)";
      const edges: Array<[ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint]> = [
        [c00, c10, b10, b00],
        [c10, c11, b11, b10],
        [c11, c01, b01, b11],
        [c01, c00, b00, b01],
      ];
      for (const [p1, p2, p3, p4] of edges) {
        ctx.beginPath();
        ctx.moveTo(p1.sx, p1.sy);
        ctx.lineTo(p2.sx, p2.sy);
        ctx.lineTo(p3.sx, p3.sy);
        ctx.lineTo(p4.sx, p4.sy);
        ctx.closePath();
        ctx.fill();
      }

      ctx.beginPath();
      ctx.moveTo(c00.sx, c00.sy);
      ctx.lineTo(c10.sx, c10.sy);
      ctx.lineTo(c11.sx, c11.sy);
      ctx.lineTo(c01.sx, c01.sy);
      ctx.closePath();
      ctx.fillStyle = ground.color ?? SIMFILE_UI_TOKENS.sceneSurface;
      ctx.fill();
      ctx.strokeStyle = ground.borderColor ?? SIMFILE_UI_TOKENS.frameCorner;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Ground grid lines
      const divisions = ground.gridDivisions ?? 8;
      if (divisions > 1) {
        ctx.strokeStyle = ground.gridColor ?? SIMFILE_UI_TOKENS.gridLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 1; i < divisions; i += 1) {
          const t = i / divisions;
          const gx = bounds.minX + (bounds.maxX - bounds.minX) * t;
          const gy = bounds.minY + (bounds.maxY - bounds.minY) * t;
          const a1 = proj(gx, bounds.minY, z0);
          const a2 = proj(gx, bounds.maxY, z0);
          ctx.moveTo(a1.sx, a1.sy);
          ctx.lineTo(a2.sx, a2.sy);
          const b1 = proj(bounds.minX, gy, z0);
          const b2 = proj(bounds.maxX, gy, z0);
          ctx.moveTo(b1.sx, b1.sy);
          ctx.lineTo(b2.sx, b2.sy);
        }
        ctx.stroke();
      }
    }

    // 3D links / paths
    for (const link of this.scene.links ?? []) {
      if (link.points.length < 2) continue;
      ctx.beginPath();
      link.points.forEach(([x, y, z], index) => {
        const pt = proj(x, y, z);
        if (index === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = link.color ?? SIMFILE_UI_TOKENS.accent;
      ctx.lineWidth = link.width ?? 1.5;
      ctx.stroke();
    }

    // Depth-sorted 3D items (farther depth first)
    const drawList = this.scene.items.map((item) => {
      const p = proj(item.x, item.y, item.z);
      const shadow = proj(item.x, item.y, bounds.minZ);
      return { item, p, shadow };
    });
    drawList.sort((a, b) => b.p.depth - a.p.depth);

    this.hitCircles = [];
    for (const { item, p, shadow } of drawList) {
      const r = Math.max(2.5, (item.radius ?? 6) * p.scale * this.zoom);
      const color = item.color ?? SIMFILE_UI_TOKENS.accent;

      // Ground shadow
      if (item.shadow !== false) {
        ctx.save();
        ctx.fillStyle = "rgba(0, 0, 0, 0.34)";
        ctx.beginPath();
        ctx.ellipse(shadow.sx, shadow.sy, r * 0.95, r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const shape = item.shape ?? "sphere";
      if (shape === "ring") {
        ctx.beginPath();
        ctx.ellipse(p.sx, p.sy, r * 1.4, r * 0.72, 0, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = item.selected ? 2.2 : 1.4;
        ctx.stroke();
      } else if (shape === "box") {
        const w = r * 1.65;
        const h = r * 1.65;
        ctx.fillStyle = color;
        ctx.fillRect(p.sx - w * 0.5, p.sy - h * 0.85, w, h);
        ctx.strokeStyle = item.selected ? SIMFILE_UI_TOKENS.ink : "rgba(255,255,255,0.22)";
        ctx.lineWidth = item.selected ? 2 : 1;
        ctx.strokeRect(p.sx - w * 0.5, p.sy - h * 0.85, w, h);
      } else if (shape === "cone") {
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy - r * 1.6);
        ctx.lineTo(p.sx - r * 0.9, p.sy + r * 0.4);
        ctx.lineTo(p.sx + r * 0.9, p.sy + r * 0.4);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      } else if (shape === "capsule") {
        const capH = r * 1.65;
        const grad = ctx.createRadialGradient(p.sx - r * 0.3, p.sy - capH * 0.45, r * 0.12, p.sx, p.sy - capH * 0.25, r * 1.5);
        grad.addColorStop(0, "rgba(255, 255, 255, 0.55)");
        grad.addColorStop(0.32, color);
        grad.addColorStop(1, "rgba(9, 12, 16, 0.85)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(p.sx - r * 0.78, p.sy - capH * 0.85, r * 1.56, capH, r * 0.78);
        ctx.fill();
        if (item.selected) {
          ctx.strokeStyle = SIMFILE_UI_TOKENS.ink;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else {
        // Shaded 3D sphere
        const grad = ctx.createRadialGradient(p.sx - r * 0.32, p.sy - r * 0.35, r * 0.1, p.sx, p.sy, r);
        grad.addColorStop(0, "rgba(255, 255, 255, 0.65)");
        grad.addColorStop(0.35, color);
        grad.addColorStop(1, "rgba(8, 12, 18, 0.88)");
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
        if (item.selected) {
          ctx.strokeStyle = SIMFILE_UI_TOKENS.ink;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      if (item.label) {
        ctx.font = `500 10px ${SIMFILE_UI_TOKENS.fontSans}`;
        ctx.fillStyle = SIMFILE_UI_TOKENS.sub;
        ctx.textAlign = "center";
        ctx.fillText(item.label, p.sx, p.sy - r - 5);
      }

      this.hitCircles.push({ sx: p.sx, sy: p.sy, r: Math.max(8, r + 3), depth: p.depth, item });
    }

    ctx.restore();
  }

  private handlePick(event: PointerEvent): void {
    if (!this.onPick || this.hitCircles.length === 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    // Check front-most first (reverse of draw order)
    for (let i = this.hitCircles.length - 1; i >= 0; i -= 1) {
      const hit = this.hitCircles[i]!;
      if (Math.hypot(x - hit.sx, y - hit.sy) <= hit.r) {
        this.onPick(hit.item);
        return;
      }
    }
  }
}
