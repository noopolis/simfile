import { useEffect, useRef, useState } from "react";

import type { RenderSettings } from "./renderSettings.js";

interface RenderSettingsPanelProps {
  onChange: (settings: RenderSettings) => void;
  settings: RenderSettings;
}

const controls: Array<{
  key: "agentScale" | "roomScale";
  label: string;
  max: number;
  min: number;
  step: number;
}> = [
  { key: "roomScale", label: "Place spread", max: 1.9, min: 0.9, step: 0.05 },
  { key: "agentScale", label: "Walker size", max: 1.4, min: 0.7, step: 0.05 },
];

/** Presentation-only map controls; they never touch the Simfile or the record. */
export function RenderSettingsPanel({ onChange, settings }: RenderSettingsPanelProps) {
  const [draft, setDraft] = useState(settings);
  const frameRef = useRef<number | null>(null);
  const latestDraftRef = useRef(settings);

  useEffect(() => {
    setDraft(settings);
    latestDraftRef.current = settings;
  }, [settings]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  const updateDraft = (next: RenderSettings) => {
    latestDraftRef.current = next;
    setDraft(next);
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      onChange(latestDraftRef.current);
    });
  };

  return (
    <div className="render-settings">
      {controls.map((control) => (
        <label className="detail-field" key={control.key}>
          <span>{control.label}</span>
          <input
            max={control.max}
            min={control.min}
            onChange={(event) => updateDraft({ ...latestDraftRef.current, [control.key]: Number(event.target.value) })}
            step={control.step}
            type="range"
            value={draft[control.key]}
          />
        </label>
      ))}
      <label className="detail-field">
        <span>Labels</span>
        <input
          checked={draft.showLabels}
          onChange={(event) => updateDraft({ ...latestDraftRef.current, showLabels: event.target.checked })}
          type="checkbox"
        />
      </label>
    </div>
  );
}
