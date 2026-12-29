import { useEffect, useMemo, useState } from "react";
import type { StudioModel } from "../../core/kinds";
import { modelLine } from "../../core/labels";
import type { StudioModelCardRaw } from "../../../lib/api";
import { deriveModelCard, type ModelCard, type ModelSection } from "../../../lib/modelCards";

/* The picker renders the plain catalog immediately and upgrades when the cards
   arrive. The last answer is kept, so opening it again shows pictures at once. */
let lastCards: Map<string, StudioModelCardRaw> | null = null;
function loadCards(): Promise<Map<string, StudioModelCardRaw>> {
  const api = typeof window !== "undefined" ? window.cc : undefined;
  return api?.studioModelCards
    ? Promise.all([api.studioModelCards(), api.modelsCatalog?.() || Promise.resolve([])])
        .then(([rows, catalog]) => {
          const byId = new Map(catalog.filter((m): m is import('../../../lib/api').ModelCatalogEntry => 'id' in m).map(m => [m.id, m]));
          return new Map((rows || []).filter(r => r.role !== 'dependency').map(r => [r.id, { ...r, previewSource: byId.get(r.id)?.previewSource || r.previewSource, previewProvenance: byId.get(r.id)?.previewProvenance || r.previewProvenance, previewMedia: byId.get(r.id)?.previewMedia || r.previewMedia }] as const));
        }).catch(() => new Map<string, StudioModelCardRaw>())
    : Promise.resolve(new Map<string, StudioModelCardRaw>());
}

export type PickerCard = ModelCard & { model: StudioModel; loading?: boolean };

/* Cards not here yet, or an old app process without them: keep the honest old subtitle. */
function fallbackCard(model: StudioModel, loading: boolean): PickerCard {
  const addOn = !!model.isLora;
  const section: ModelSection = addOn ? "Style add-ons" : model.surface === "image" ? "Make image" : "Make video";
  const description = modelLine(model);
  return {
    model,
    loading,
    id: model.id,
    name: model.id,
    title: model.label,
    description,
    badge: addOn ? "Add-on" : "Model",
    technical: addOn ? "LoRA" : "Base model",
    addOn,
    age: null,
    section,
    inputs: [{ name: "prompt", required: true }],
    triggers: [],
    tags: [],
    goodFor: description,
    give: "prompt",
    get: model.surface === "image" ? "A still image (PNG)" : "An MP4 clip",
    tips: [],
    preview: null,
    searchText: `${model.label} ${model.id} ${description}`.toLowerCase(),
  };
}

/* The cards of these models: plain at once, with pictures and words when they arrive. Read again when a model comes or goes. */
export function useModelCards(models: StudioModel[]): PickerCard[] {
  const [raw, setRaw] = useState<Map<string, StudioModelCardRaw> | null>(lastCards);
  const ids = models.map((m) => m.id).join("|");
  useEffect(() => { // once per set of models
    let alive = true;
    void loadCards().then((m) => {
      if (m.size) lastCards = m;
      if (alive) setRaw(m);
    });
    return () => {
      alive = false;
    };
  }, [ids]);
  return useMemo(
    () =>
      models.map((model) => {
        const r = raw?.get(model.id);
        return r ? { ...deriveModelCard(r, model.label), model } : fallbackCard(model, raw === null);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [raw, ids],
  );
}
