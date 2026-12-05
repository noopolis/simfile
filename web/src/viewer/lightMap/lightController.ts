import { fitCamera, panCamera, zoomCameraAt, type LightCamera, type LightViewport } from "./lightCamera.js";
import { drawLightMap } from "./lightDraw.js";
import {
  emptyHitTargets,
  hitTestLightMap,
  selectionForHit,
  type LightHit,
  type LightHitTargets,
} from "./lightHitTest.js";
import { lightDataPalette, readLightTheme, type LightTheme } from "./lightPalette.js";
import { buildPlanStaticScene, placePlanFrame, type PlanLayer } from "./planScene.js";
import {
  buildLightStaticScene,
  placeLightFrame,
  type LightFrame,
  type LightStaticScene,
  type LightWorldInput,
} from "./lightScene.js";

export interface LightView {
  readonly agentScale: number;
  readonly paletteId: string;
  readonly selectedId: string;
  readonly showLabels: boolean;
  readonly tick: number;
}

interface MapPerfGlobal {
  __SIMFILE_MAP_PERF__?: { draws: number; drawMs: number[] };
}

/** Draw timings for the playback diagnostics readout, bounded to the latest 240 frames. */
export const mapDrawPerf = (): { draws: number; drawMs: number[] } =>
  ((globalThis as MapPerfGlobal).__SIMFILE_MAP_PERF__ ??= { draws: 0, drawMs: [] });

const recordDraw = (ms: number): void => {
  const perf = mapDrawPerf();
  perf.draws += 1;
  perf.drawMs.push(ms);
  if (perf.drawMs.length > 240) perf.drawMs.splice(0, perf.drawMs.length - 240);
};

/**
 * Owns one canvas: sizing at the device pixel ratio, a single coalesced
 * animation frame per change, and pointer pan, zoom, hover and click.
 * It never advances time; the host passes the tick it should show.
 */
export class LightMapController {
  private camera: LightCamera = { ox: 0, oy: 0, scale: 1 };
  private fitted: LightCamera = this.camera;
  private userMoved = false;
  private viewport: LightViewport = { height: 0, width: 0 };
  private dpr = 1;
  private world?: LightWorldInput;
  private scene?: LightStaticScene;
  private frame?: LightFrame;
  private frameTick = Number.NaN;
  private view: LightView = { agentScale: 1, paletteId: "violet", selectedId: "", showLabels: true, tick: 0 };
  private theme: LightTheme;
  private hover?: LightHit;
  private targets: LightHitTargets = emptyHitTargets();
  private pending = 0;
  private drag?: { moved: boolean; pointerId: number; x: number; y: number };
  private readonly observer: ResizeObserver;
  private readonly context: CanvasRenderingContext2D;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onSelect: (id: string) => void,
    private readonly onFrame?: (frame: LightFrame) => void,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D canvas is unavailable");
    this.context = context;
    this.theme = readLightTheme(canvas);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("dblclick", this.onDoubleClick);
    this.resize();
  }

  setWorld(world: LightWorldInput): void {
    const sameLayout = this.world !== undefined
      && this.world.plan === world.plan
      && this.world.rooms === world.rooms
      && this.world.roomPaths === world.roomPaths
      && this.world.spatialSamples === world.spatialSamples
      && this.world.roomScale === world.roomScale;
    this.world = world;
    if (!sameLayout || this.scene === undefined) {
      this.scene = world.plan ? buildPlanStaticScene(world.plan) : buildLightStaticScene(world);
      this.refit(!this.userMoved || this.scene === undefined);
    }
    this.frameTick = Number.NaN;
    this.schedule();
  }

  setView(view: LightView): void {
    const previous = this.view;
    if (previous.tick === view.tick && previous.selectedId === view.selectedId
      && previous.agentScale === view.agentScale && previous.paletteId === view.paletteId
      && previous.showLabels === view.showLabels) return;
    if (view.tick !== previous.tick) this.frameTick = Number.NaN;
    this.view = view;
    this.schedule();
  }

  /** Re-reads theme tokens, for a skin or theme change. */
  refreshTheme(): void {
    this.theme = readLightTheme(this.canvas);
    this.schedule();
  }

  /** Centres the map on a place, walker or body by id, zooming in a little if the view is wide. */
  focus(id: string): void {
    if (!this.scene || this.viewport.width === 0) return;
    const place = this.scene.places.find((candidate) => candidate.id === id);
    const actor = this.frame?.actors.find((candidate) => candidate.id === id);
    const body = this.frame?.bodies.find((candidate) => candidate.id === id || candidate.nodeId === id);
    const target = actor ?? body ?? place;
    if (!target) return;
    const scale = Math.max(this.camera.scale, this.fitted.scale * 1.6);
    this.camera = {
      ox: this.viewport.width / 2 - target.x * scale,
      oy: this.viewport.height / 2 + target.y * scale,
      scale,
    };
    this.userMoved = true;
    this.schedule();
  }

  fit(): void {
    this.userMoved = false;
    this.refit(true);
    this.schedule();
  }

  destroy(): void {
    if (this.pending) cancelAnimationFrame(this.pending);
    this.pending = 0;
    this.observer.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("dblclick", this.onDoubleClick);
  }

  private refit(applyToCamera: boolean): void {
    if (!this.scene || this.viewport.width === 0 || this.viewport.height === 0) return;
    const fitted = fitCamera(this.scene.bounds, this.viewport);
    if (applyToCamera) {
      this.camera = fitted;
    } else if (this.fitted.scale > 0) {
      // Keep the user's zoom relative to the fit and their pan relative to the centre.
      const ratio = this.camera.scale / this.fitted.scale;
      this.camera = { ox: this.camera.ox - this.fitted.ox + fitted.ox, oy: this.camera.oy - this.fitted.oy + fitted.oy, scale: fitted.scale * ratio };
    }
    this.fitted = fitted;
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(0, Math.round(rect.width));
    const height = Math.max(0, Math.round(rect.height));
    const dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
    if (width === this.viewport.width && height === this.viewport.height && dpr === this.dpr) return;
    this.viewport = { height, width };
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.refit(!this.userMoved);
    this.schedule();
  }

  private schedule(): void {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.draw();
    });
  }

  private draw(): void {
    if (!this.world || !this.scene || this.viewport.width === 0 || this.viewport.height === 0) return;
    const started = performance.now();
    if (this.frame === undefined || this.frameTick !== this.view.tick) {
      this.frame = this.scene.plan
        ? placePlanFrame(this.world, this.scene as LightStaticScene & { plan: PlanLayer }, this.view.tick)
        : placeLightFrame(this.world, this.scene, this.view.tick);
      this.frameTick = this.view.tick;
      this.onFrame?.(this.frame);
    }
    this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.targets = drawLightMap(this.context, {
      agentScale: this.view.agentScale,
      camera: this.camera,
      dpr: this.dpr,
      frame: this.frame,
      ...(this.hover ? { hover: this.hover } : {}),
      palette: lightDataPalette(this.view.paletteId),
      scene: this.scene,
      selectedId: this.view.selectedId,
      showLabels: this.view.showLabels,
      theme: this.theme,
      viewport: this.viewport,
    });
    recordDraw(performance.now() - started);
  }

  private local(event: PointerEvent | WheelEvent | MouseEvent): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const [x, y] = this.local(event);
    this.drag = { moved: false, pointerId: event.pointerId, x, y };
    this.canvas.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const [x, y] = this.local(event);
    if (this.drag && this.drag.pointerId === event.pointerId) {
      const dx = x - this.drag.x;
      const dy = y - this.drag.y;
      if (this.drag.moved || Math.hypot(dx, dy) > 3) {
        this.drag = { ...this.drag, moved: true, x, y };
        this.camera = panCamera(this.camera, dx, dy);
        this.userMoved = true;
        this.canvas.style.cursor = "grabbing";
        this.schedule();
      }
      return;
    }
    const hit = hitTestLightMap(this.targets, x, y);
    if (hit?.id !== this.hover?.id || hit?.kind !== this.hover?.kind) {
      this.hover = hit;
      this.canvas.style.cursor = hit ? "pointer" : "grab";
      this.schedule();
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    this.drag = undefined;
    this.canvas.releasePointerCapture?.(event.pointerId);
    this.canvas.style.cursor = "grab";
    if (drag?.moved) return;
    const [x, y] = this.local(event);
    const id = selectionForHit(hitTestLightMap(this.targets, x, y));
    if (id !== undefined) this.onSelect(id);
  };

  private readonly onPointerLeave = (): void => {
    if (this.hover === undefined) return;
    this.hover = undefined;
    this.schedule();
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const [x, y] = this.local(event);
    const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0018));
    this.camera = zoomCameraAt(this.camera, x, y, factor, this.fitted.scale);
    this.userMoved = true;
    this.schedule();
  };

  private readonly onDoubleClick = (): void => this.fit();
}
