import { ensureSimfileUiStyles } from "./tokens.js";
import type {
  GridLayoutOptions,
  SimfilePrimitive,
  SplitViewOptions,
  ViewportSize,
} from "./types.js";

export function computeSplitSizes(
  size: ViewportSize,
  ratio: number,
  stackBelowPx: number,
): { stacked: boolean; primary: ViewportSize; secondary: ViewportSize } {
  const clampedRatio = Math.max(0.15, Math.min(0.85, ratio));
  const stacked = size.width < stackBelowPx;
  if (stacked) {
    const primaryH = Math.max(120, Math.floor(size.height * clampedRatio));
    const secondaryH = Math.max(120, size.height - primaryH);
    return {
      stacked: true,
      primary: { width: size.width, height: primaryH },
      secondary: { width: size.width, height: secondaryH },
    };
  }
  const primaryW = Math.max(180, Math.floor(size.width * clampedRatio));
  const secondaryW = Math.max(180, size.width - primaryW);
  return {
    stacked: false,
    primary: { width: primaryW, height: size.height },
    secondary: { width: secondaryW, height: size.height },
  };
}

export class SplitView implements SimfilePrimitive {
  private readonly primary: SimfilePrimitive;
  private readonly secondary: SimfilePrimitive;
  private readonly ratio: number;
  private readonly stackBelowPx: number;
  private readonly wrapper: HTMLDivElement;
  private readonly primaryPane: HTMLDivElement;
  private readonly secondaryPane: HTMLDivElement;

  constructor(primary: SimfilePrimitive, secondary: SimfilePrimitive, options: SplitViewOptions = {}) {
    this.primary = primary;
    this.secondary = secondary;
    this.ratio = options.ratio ?? 0.54;
    this.stackBelowPx = options.stackBelowPx ?? 760;
    this.wrapper = document.createElement("div");
    this.wrapper.className = "sf-split-view";
    this.primaryPane = document.createElement("div");
    this.primaryPane.className = "sf-split-pane sf-split-primary";
    this.secondaryPane = document.createElement("div");
    this.secondaryPane.className = "sf-split-pane sf-split-secondary";
    this.wrapper.append(this.primaryPane, this.secondaryPane);
  }

  mount(parent: HTMLElement): void {
    ensureSimfileUiStyles(parent.ownerDocument);
    parent.replaceChildren(this.wrapper);
    this.primary.mount(this.primaryPane);
    this.secondary.mount(this.secondaryPane);
  }

  resize(size: ViewportSize): void {
    const layout = computeSplitSizes(size, this.ratio, this.stackBelowPx);
    this.wrapper.classList.toggle("sf-split-stacked", layout.stacked);
    if (layout.stacked) {
      this.wrapper.style.gridTemplateColumns = "minmax(0, 1fr)";
      this.wrapper.style.gridTemplateRows = `${layout.primary.height}px ${layout.secondary.height}px`;
    } else {
      this.wrapper.style.gridTemplateColumns = `${layout.primary.width}px ${layout.secondary.width}px`;
      this.wrapper.style.gridTemplateRows = "minmax(0, 1fr)";
    }
    this.primary.resize(layout.primary);
    this.secondary.resize(layout.secondary);
  }

  fit(): void {
    this.primary.fit?.();
    this.secondary.fit?.();
  }

  destroy(): void {
    this.primary.destroy();
    this.secondary.destroy();
    this.wrapper.remove();
  }
}

export function computeGridCells(
  size: ViewportSize,
  count: number,
  columns: number,
  minCellWidthPx: number,
): { cols: number; rows: number; cellSize: ViewportSize } {
  const maxFitCols = Math.max(1, Math.floor(size.width / Math.max(1, minCellWidthPx)));
  const cols = Math.max(1, Math.min(count, columns, maxFitCols));
  const rows = Math.max(1, Math.ceil(count / cols));
  return {
    cols,
    rows,
    cellSize: {
      width: Math.max(120, Math.floor(size.width / cols)),
      height: Math.max(120, Math.floor(size.height / rows)),
    },
  };
}

export class GridLayout implements SimfilePrimitive {
  private readonly children: readonly SimfilePrimitive[];
  private readonly columns: number;
  private readonly minCellWidthPx: number;
  private readonly wrapper: HTMLDivElement;
  private readonly cells: HTMLDivElement[];

  constructor(children: readonly SimfilePrimitive[], options: GridLayoutOptions = {}) {
    this.children = children;
    this.columns = options.columns ?? 2;
    this.minCellWidthPx = options.minCellWidthPx ?? 320;
    this.wrapper = document.createElement("div");
    this.wrapper.className = "sf-grid-layout";
    this.cells = children.map(() => {
      const cell = document.createElement("div");
      cell.className = "sf-grid-cell";
      this.wrapper.append(cell);
      return cell;
    });
  }

  mount(parent: HTMLElement): void {
    ensureSimfileUiStyles(parent.ownerDocument);
    parent.replaceChildren(this.wrapper);
    this.children.forEach((child, index) => {
      const cell = this.cells[index];
      if (cell) child.mount(cell);
    });
  }

  resize(size: ViewportSize): void {
    const layout = computeGridCells(size, this.children.length, this.columns, this.minCellWidthPx);
    this.wrapper.style.gridTemplateColumns = `repeat(${layout.cols}, minmax(0, 1fr))`;
    this.wrapper.style.gridTemplateRows = `repeat(${layout.rows}, minmax(0, 1fr))`;
    for (const child of this.children) {
      child.resize(layout.cellSize);
    }
  }

  fit(): void {
    for (const child of this.children) child.fit?.();
  }

  destroy(): void {
    for (const child of this.children) child.destroy();
    this.wrapper.remove();
  }
}
