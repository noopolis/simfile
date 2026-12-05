/**
 * The console theme (surfaces, text, accent) comes from CSS custom properties;
 * data palettes color the records themselves. Changing one never changes the other.
 */
export interface LightTheme {
  readonly accent: string;
  readonly accentHi: string;
  readonly faint: string;
  readonly ink: string;
  readonly line: string;
  readonly mono: string;
  readonly sans: string;
  readonly scene: string;
  readonly sub: string;
}

export interface LightDataPalette {
  readonly body: string;
  readonly id: LightPaletteId;
  readonly label: string;
  readonly walker: string;
  readonly walkerRest: string;
  readonly walkerText: string;
}

export type LightPaletteId = "violet" | "ember" | "ice";

export const lightDataPalettes: readonly LightDataPalette[] = [
  { body: "#7c5cff", id: "violet", label: "Violet", walker: "#eef3ef", walkerRest: "#a891ff", walkerText: "#0b0b12" },
  { body: "#ef8b74", id: "ember", label: "Ember", walker: "#f6c177", walkerRest: "#ef8b74", walkerText: "#1a0f08" },
  { body: "#6ea8fe", id: "ice", label: "Ice", walker: "#d7ecff", walkerRest: "#6ea8fe", walkerText: "#07101c" },
];

export const lightDataPalette = (id: string): LightDataPalette =>
  lightDataPalettes.find((palette) => palette.id === id) ?? lightDataPalettes[0]!;

export const fallbackLightTheme: LightTheme = {
  accent: "#7c5cff",
  accentHi: "#a891ff",
  faint: "#748178",
  ink: "#eef3ef",
  line: "rgba(255, 255, 255, 0.09)",
  mono: "\"Geist Mono\", ui-monospace, monospace",
  sans: "Geist, system-ui, sans-serif",
  scene: "#0c1018",
  sub: "#bdc8c0",
};

/** Reads the theme tokens in effect on `element`, so skins and themes apply without code. */
export const readLightTheme = (element: Element): LightTheme => {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    accent: token("--accent", fallbackLightTheme.accent),
    accentHi: token("--accent-hi", fallbackLightTheme.accentHi),
    faint: token("--faint", fallbackLightTheme.faint),
    ink: token("--ink", fallbackLightTheme.ink),
    line: token("--line", fallbackLightTheme.line),
    mono: token("--mono", fallbackLightTheme.mono),
    sans: token("--sans", fallbackLightTheme.sans),
    scene: token("--scene", fallbackLightTheme.scene),
    sub: token("--sub", fallbackLightTheme.sub),
  };
};
