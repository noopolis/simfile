import { DetailList } from "../shell/index.js";
import { inspectionSnapshotAtTick } from "./inspectionModel.js";
import { spatialObjectAtTick } from "./spatialObjectModel.js";
import type {
  ViewerNode,
  ViewerSpatialSample,
  ViewerTraceInspection,
  ViewerTraceInspectionSample,
} from "./types.js";

interface NodeDetailsProps {
  inspection?: ViewerTraceInspection;
  inspectionSamples: readonly ViewerTraceInspectionSample[];
  node: ViewerNode;
  spatialSamples: readonly ViewerSpatialSample[];
  tick: number;
}

const unavailable = "unavailable";

export function NodeDetails({
  inspection,
  inspectionSamples,
  node,
  spatialSamples,
  tick,
}: NodeDetailsProps) {
  const object = spatialObjectAtTick(spatialSamples, tick, node.id);
  const cursorInspection = inspectionSnapshotAtTick(
    inspectionSamples,
    tick,
    node.id,
    inspection,
  );
  const position = object?.position.map((value) => value.toFixed(3)).join(", ") ?? unavailable;
  const velocity = object?.velocity?.map((value) => value.toFixed(3)).join(", ") ?? unavailable;
  return (
    <div className="selection-details">
      <div className="selection-head">
        <strong>{node.label}</strong>
        <span>{node.kind} · {node.value}</span>
      </div>
      <DetailList
        rows={[
          ["scope", node.scope],
          ["status", node.subtitle],
          ["position", position],
          ["velocity", velocity],
          ...(cursorInspection?.fields ?? []).map((field) => [field.label, field.value] as const),
        ]}
      />
      <p className="detail-copy-quiet">{node.detail}</p>
    </div>
  );
}
