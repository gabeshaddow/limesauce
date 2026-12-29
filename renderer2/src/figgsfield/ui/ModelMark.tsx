import { modelArt } from "../core/backdrop";
import type { StudioModel } from "../core/kinds";
import "./controls.css";

/** Small round swatch of a model, always the same for the same model. */
export function ModelMark({ model, size = 16 }: { model: Pick<StudioModel, "id" | "surface">; size?: number }) {
  return <span className="fg-model-mark" aria-hidden="true" style={{ width: size, height: size, background: modelArt(model.surface, model.id) }} />;
}
