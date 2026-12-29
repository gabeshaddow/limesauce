// One row of the app's model list, as a model of this page. Null: the page cannot run it.
// setup-check.cjs (usableModel) has the same rule in its own words. Change both or neither.
import words from "../../../../config/studio-words.json" with { type: "json" };
import type { ModelCatalogEntry, ModelCatalogItem } from "../../lib/api.ts";
import { modelPresentation } from "../../lib/modelPresentation.ts";
import { aspectFor, presetSettingFields } from "../../lib/modelPresets.ts";
import type { ModelPresetSummary } from "../../lib/modelPresets.ts";
import type { AmountDial, ChoiceDial, Dial, StudioModel } from "./kinds.ts";

type Row = ModelCatalogEntry & { preset?: ModelPresetSummary };
const STYLE_MAX = 1.5;

const shapeDial = (values: readonly string[], start: string): ChoiceDial => ({ type: "enum", values, default: start });

export function toStudioModel(item: ModelCatalogItem): StudioModel | null {
  const row = item as Row;
  if (!row.compatible || row.role === "workflow" || row.role === "dependency" || row.modelFamily === "music") return null;
  switch (row.action) {
    case "generate": return pictureModel(row, false);
    case "lora": return pictureModel(row, true);
    case "load": return videoModel(row, false);
    case "lora-load": return videoModel(row, true);
    default: return null;
  }
}

function pictureModel(row: Row, isStyle: boolean): StudioModel {
  const { preset } = row;
  const shapes = words.shapes.image;
  return {
    id: row.id,
    surface: "image",
    label: modelPresentation(row).label,
    roles: { reference: 1 },
    // The composer shows the settings in this order.
    settings: { aspectRatio: shapeDial(shapes, aspectFor(preset, shapes, "1:1")), ...presetSettingFields(preset, isStyle) },
    file: row.name,
    base: preset?.baseName || row.base || "",
    ...(preset && { preset }),
    ...(isStyle && { isLora: true }),
    ...(row.edits && { edits: true }),
  };
}

function videoModel(row: Row, isStyle: boolean): StudioModel | null {
  if (/ltx/i.test(row.name)) return null; // Those files are not a complete set here.
  const h3 = /h3|minimax/i.test(row.name) || row.base === "MiniMax H3";
  if (!h3 && !/wan/i.test(row.name) && !/wan/i.test(row.base ?? "")) return null;
  const { preset } = row;
  const length: AmountDial = { type: "range", ...(h3 ? words.seconds.h3 : row.needsPicture ? words.seconds.photo : words.seconds.wan) };
  const settings: Record<string, Dial> = { aspectRatio: shapeDial(words.shapes.video, "16:9"), duration: length };
  // Only a strength the style's maker gave is shown. Without one the engine uses its own.
  const strength = preset?.loraStrength;
  if (h3 && isStyle && typeof strength === "number" && preset?.from?.loraStrength === "lora preset")
    settings.loraStrength = { type: "range", min: 0, max: STYLE_MAX, step: 0.05, default: Math.min(STYLE_MAX, strength) };
  return {
    id: row.id,
    surface: "video",
    label: modelPresentation(row).label,
    roles: row.needsPicture ? { start: 1, end: 1 } : row.frames ? { start: 1, end: 1, reference: 1, video: 1 } : { start: 1, reference: 1, video: 1 },
    settings,
    ...(preset && { preset }),
    ...(isStyle && { isLora: true }),
    ...(row.needsPicture && { needsPicture: true }),
  };
}
