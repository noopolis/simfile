export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface SimfilePrimitive {
  mount(parent: HTMLElement): void;
  resize(size: ViewportSize): void;
  fit?(): void;
  destroy(): void;
}

export interface HudMetricSpec {
  readonly label: string;
  readonly value: string | number;
  readonly accent?: boolean;
  /** Optional change over a recent window, already formatted (for example "+4"). */
  readonly delta?: string;
  readonly direction?: "up" | "down" | "flat";
}

export interface HudSegmentedOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: string;
  readonly title?: string;
  readonly disabled?: boolean;
}

export interface HudSegmentedControl {
  readonly kind: "segmented";
  readonly id: string;
  readonly label?: string;
  readonly value: string;
  readonly options: readonly HudSegmentedOption[];
  readonly onChange: (value: string) => void;
}

export interface HudSelectControl {
  readonly kind: "select";
  readonly id: string;
  readonly label?: string;
  readonly value: string;
  readonly options: readonly Readonly<{ value: string; label: string }>[];
  readonly onChange: (value: string) => void;
}

export interface HudToggleControl {
  readonly kind: "toggle";
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly icon?: string;
  readonly title?: string;
  readonly onChange: (checked: boolean) => void;
}

export interface HudActionControl {
  readonly kind: "action";
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly title?: string;
  readonly onClick: () => void;
}

export type HudControlSpec =
  | HudSegmentedControl
  | HudSelectControl
  | HudToggleControl
  | HudActionControl;

export interface HudGradientLegend {
  readonly kind: "gradient";
  readonly label: string;
  readonly gradient: string;
}

export interface HudSwatchItem {
  readonly label: string;
  readonly color: string;
  readonly style?: "box" | "line" | "dot";
}

export interface HudSwatchesLegend {
  readonly kind: "swatches";
  readonly items: readonly HudSwatchItem[];
}

export type HudLegendSpec = HudGradientLegend | HudSwatchesLegend;

export interface HudBadgeSpec {
  readonly text: string;
  readonly tone?: "neutral" | "accent" | "warn";
}

export interface HudTitleSpec {
  readonly name: string;
  readonly detail?: string;
}

export interface HudPlaybackSpec {
  readonly playing: boolean;
  /** Primary readout, for example a clock or tick label. */
  readonly label: string;
  readonly detail?: string;
  /** Omit for a read-only readout (a recorded replay driven elsewhere). */
  readonly onToggle?: () => void;
}

/**
 * Slots follow the world view convention: the simulation toolbox at the top
 * left, the host's editing action at the top right, location at the top
 * center, view controls at the bottom center, camera zoom at the bottom left
 * and playback at the bottom right.
 */
export type HudSlotName = "toolbox" | "edit" | "location" | "view" | "zoom" | "playback";

export interface HudOverlaySpec {
  /** Toolbox header: the simulation's name and a one-line summary. */
  readonly title?: HudTitleSpec | null;
  /** Toolbox figures, drawn as fixed-width tiles. */
  readonly metrics?: readonly HudMetricSpec[];
  /** Toolbox tools that act on the running simulation. */
  readonly tools?: readonly HudControlSpec[];
  /** Drawn inside the toolbox, under its figures. */
  readonly legend?: HudLegendSpec | null;
  /** Top center: where the camera is, outermost first. */
  readonly location?: readonly string[];
  /** Top right: reserved for the host's editing action. */
  readonly edit?: readonly HudControlSpec[];
  /** Bottom center: camera mode and layer toggles. */
  readonly controls?: readonly HudControlSpec[];
  /** Bottom left: camera zoom and fit. */
  readonly zoom?: readonly HudControlSpec[];
  /** Bottom right: play, pause and the clock. */
  readonly playback?: HudPlaybackSpec | null;
  /** A short status shown in the playback dock when no playback is given. */
  readonly badge?: HudBadgeSpec | null;
}

export interface HudHost {
  update(overlay: HudOverlaySpec | null | undefined): void;
  /** The slot element, for renderers that mount their own docks. */
  slot(name: HudSlotName): HTMLElement;
  resetControls(): void;
  destroy(): void;
}

export interface Field3DBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface Field3DGround {
  readonly color?: string;
  readonly edgeColor?: string;
  readonly borderColor?: string;
  readonly gridColor?: string;
  readonly gridDivisions?: number;
}

export interface Field3DItem<TRaw = unknown> {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius?: number;
  readonly color?: string;
  readonly shape?: "sphere" | "capsule" | "cone" | "box" | "ring";
  readonly heading?: number;
  readonly shadow?: boolean;
  readonly label?: string;
  readonly selected?: boolean;
  readonly raw?: TRaw;
}

export interface Field3DLink {
  readonly points: readonly (readonly [number, number, number])[];
  readonly color?: string;
  readonly width?: number;
}

export interface Field3DScene<TRaw = unknown> {
  readonly bounds: Field3DBounds;
  readonly background?: string;
  readonly ground?: boolean | Field3DGround;
  readonly links?: readonly Field3DLink[];
  readonly items: readonly Field3DItem<TRaw>[];
}

export interface Field2DBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface Field2DHeatmapCell {
  readonly x: number;
  readonly y: number;
  readonly v: number;
}

export interface Field2DHeatmap {
  readonly cellSize?: number;
  readonly rgb?: string;
  readonly cells: readonly Field2DHeatmapCell[];
}

export interface Field2DLandmark {
  readonly x: number;
  readonly y: number;
  readonly radius?: number;
  readonly fill?: string;
  readonly stroke?: string;
  readonly lineWidth?: number;
  readonly label?: string;
}

export interface Field2DTrail {
  readonly points: readonly (readonly [number, number])[];
  readonly color?: string;
  readonly width?: number;
}

export interface Field2DItem<TRaw = unknown> {
  readonly x: number;
  readonly y: number;
  readonly heading?: number;
  readonly size?: number;
  readonly shape?: "dot" | "chevron";
  readonly color?: string;
  readonly selected?: boolean;
  readonly raw?: TRaw;
  readonly draw?: (ctx: CanvasRenderingContext2D, scale: number, item: Field2DItem<TRaw>) => void;
}

export interface Field2DScene<TRaw = unknown> {
  readonly bounds?: Field2DBounds;
  readonly heatmap?: Field2DHeatmap | null;
  readonly landmarks?: readonly Field2DLandmark[];
  readonly trails?: readonly Field2DTrail[];
  readonly items?: readonly Field2DItem<TRaw>[];
}

export interface Grid2DPath {
  readonly points: readonly (readonly [number, number])[];
  readonly color?: string;
  readonly width?: number;
  readonly opacity?: number;
}

export interface Grid2DMarker {
  readonly x: number;
  readonly y: number;
  readonly kind?: "dot" | "crosshair";
  readonly r?: number;
  readonly fill?: string;
  readonly color?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
}

export interface Grid2DScene {
  readonly cols: number;
  readonly rows: number;
  readonly cells?: ReadonlyMap<string, string>;
  readonly paths?: readonly Grid2DPath[];
  readonly markers?: readonly Grid2DMarker[];
}

export interface SeriesTrack {
  readonly color?: string;
  readonly width?: number;
  readonly dashed?: boolean;
  readonly points: readonly (readonly [number, number])[];
  readonly allPoints?: readonly (readonly [number, number])[];
}

export interface SeriesPanel {
  readonly title?: string;
  readonly weight?: number;
  readonly yMin?: number;
  readonly yMax?: number;
  readonly series: readonly SeriesTrack[];
}

export interface SeriesPlotScene {
  readonly xMin?: number;
  readonly xMax?: number;
  readonly cursorX?: number;
  readonly xLabel?: string;
  readonly panels: readonly SeriesPanel[];
}

export interface DistributionBarItem {
  readonly label: string;
  readonly value: number;
  readonly color?: string;
  readonly displayValue?: string;
}

export interface DistributionBarsScene {
  readonly title?: string;
  readonly maxValue?: number;
  readonly bars: readonly DistributionBarItem[];
}

export interface NetworkGraphGroup {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface NetworkGraphNode {
  readonly id: string;
  readonly label: string;
  readonly value?: string;
  readonly scope?: string;
  readonly x: number;
  readonly y: number;
  readonly w?: number;
  readonly h?: number;
  readonly selected?: boolean;
  readonly highlight?: boolean;
}

export interface NetworkGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind?: "data" | "action";
  readonly label?: string;
  readonly curve?: number;
  readonly active?: boolean;
}

export interface NetworkGraphScene {
  readonly groups?: readonly NetworkGraphGroup[];
  readonly nodes: readonly NetworkGraphNode[];
  readonly edges: readonly NetworkGraphEdge[];
}

export interface SplitViewOptions {
  readonly ratio?: number;
  readonly stackBelowPx?: number;
}

export interface GridLayoutOptions {
  readonly columns?: number;
  readonly minCellWidthPx?: number;
}
