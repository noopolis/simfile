/**
 * Top-down camera for the light map: world x to the right, world y up.
 * A screen point is `(ox + x * scale, oy - y * scale)` in CSS pixels.
 */
export interface LightCamera {
  readonly ox: number;
  readonly oy: number;
  readonly scale: number;
}

export interface LightBounds {
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
}

export interface LightViewport {
  readonly height: number;
  readonly width: number;
}

/** Zoom is bounded relative to the fitted scale so the world never vanishes. */
export const minZoomRatio = 0.25;
export const maxZoomRatio = 40;

export const emptyBounds = (): LightBounds => ({ maxX: 1, maxY: 1, minX: -1, minY: -1 });

export const fitCamera = (
  bounds: LightBounds,
  viewport: LightViewport,
  padding = { bottom: 64, left: 40, right: 40, top: 84 },
): LightCamera => {
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
  const usableWidth = Math.max(1, viewport.width - padding.left - padding.right);
  const usableHeight = Math.max(1, viewport.height - padding.top - padding.bottom);
  const scale = Math.min(usableWidth / spanX, usableHeight / spanY);
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  const screenCenterX = padding.left + usableWidth / 2;
  const screenCenterY = padding.top + usableHeight / 2;
  return {
    ox: screenCenterX - centerX * scale,
    oy: screenCenterY + centerY * scale,
    scale,
  };
};

export const toScreen = (camera: LightCamera, x: number, y: number): [number, number] =>
  [camera.ox + x * camera.scale, camera.oy - y * camera.scale];

export const toWorld = (camera: LightCamera, sx: number, sy: number): [number, number] =>
  [(sx - camera.ox) / camera.scale, (camera.oy - sy) / camera.scale];

export const panCamera = (camera: LightCamera, dx: number, dy: number): LightCamera =>
  ({ ox: camera.ox + dx, oy: camera.oy + dy, scale: camera.scale });

/** Zooms by `factor` keeping the world point under `(sx, sy)` fixed on screen. */
export const zoomCameraAt = (
  camera: LightCamera,
  sx: number,
  sy: number,
  factor: number,
  fittedScale: number,
): LightCamera => {
  const scale = Math.min(
    fittedScale * maxZoomRatio,
    Math.max(fittedScale * minZoomRatio, camera.scale * factor),
  );
  const [wx, wy] = toWorld(camera, sx, sy);
  return { ox: sx - wx * scale, oy: sy + wy * scale, scale };
};

/** Grows bounds by a fraction of their span, with a floor so a single point still frames. */
export const padBounds = (bounds: LightBounds, fraction: number, floor: number): LightBounds => {
  const padX = Math.max(floor, (bounds.maxX - bounds.minX) * fraction);
  const padY = Math.max(floor, (bounds.maxY - bounds.minY) * fraction);
  return {
    maxX: bounds.maxX + padX,
    maxY: bounds.maxY + padY,
    minX: bounds.minX - padX,
    minY: bounds.minY - padY,
  };
};

/** World spacing of the backdrop dot grid: a 1, 2, 5 step at least `minPx` apart on screen. */
export const gridStep = (scale: number, minPx = 28): number => {
  const raw = minPx / Math.max(1e-9, scale);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  for (const step of [1, 2, 5, 10]) {
    if (step * magnitude >= raw) return step * magnitude;
  }
  return 10 * magnitude;
};
