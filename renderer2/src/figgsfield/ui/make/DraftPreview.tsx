// Live draft preview (Leftovers c): picking a different model, LoRA or preset (model settings) shows a fast
// low-step, 512 px draft of the current prompt. The main process renders it through the same generate()
// graph as a real run (local-models.cjs, draft option) and queues it at the lowest priority, so it never
// holds up a real job. A newer swap replaces the older draft; Cancel drops the one in flight.
import { useEffect, useRef, useState } from "react";

import { useDials, usePictureWords } from "../../core/choices";
import { cc } from "../../../lib/api";
import { buttonClass } from "../controls";
import { PRESET_KEYS } from "../../../lib/modelPresets";
import type { StudioDraftResult } from "../../../lib/api";
import type { MakeKind } from "../../core/kinds";
import { X } from "lucide-react";
import "./draft.css";

type State = { phase: "idle" } | { phase: "waiting"; for: string } | { phase: "done"; res: StudioDraftResult } | { phase: "error"; error: string } | { phase: "cancelled" };

const pickPreset = (s: Record<string, unknown> | undefined) => {
  const kept: Record<string, unknown> = {};
  for (const k of PRESET_KEYS) if (s && s[k] !== undefined) kept[k] = s[k];
  return kept;
};

export function DraftPreview({ modelId, modelTitle, kind: surface }: { modelId: string; modelTitle: string; kind: MakeKind }) {
  const settings = useDials((s) => s.byModel[modelId]);
  const preset = JSON.stringify(pickPreset(settings));
  const aspect = typeof settings?.aspectRatio === "string" ? (settings.aspectRatio as string) : undefined;
  const [st, setSt] = useState<State>({ phase: "idle" });
  const seen = useRef<string | null>(null);
  const seq = useRef(0);

  useEffect(() => { // a swap of the model or of its look
    const sig = modelId + "|" + preset;
    // Only a swap asks for a draft: the first model shown and prompt typing do not.
    if (seen.current === null) { seen.current = sig; return; }
    if (seen.current === sig) return;
    seen.current = sig;
    if (surface !== "image" || !cc().studioDraft) return;
    const prompt = usePictureWords.getState().text;
    if (!prompt.trim()) return;
    const my = ++seq.current;
    setSt({ phase: "waiting", for: modelTitle });
    const t = setTimeout(async () => {
      const r = await cc().studioDraft!({ id: modelId, prompt, aspectRatio: aspect, settings: JSON.parse(preset) });
      if (my !== seq.current) return;
      if (r?.ok) setSt({ phase: "done", res: r });
      else if (r?.cancelled) setSt({ phase: "cancelled" });
      else setSt({ phase: "error", error: r?.error || "The draft did not render." });
    }, 300);
    return () => clearTimeout(t);
  }, [modelId, preset, surface]); // eslint-disable-line react-hooks/exhaustive-deps

  if (st.phase === "idle") return null;
  const cancel = async () => { seq.current++; await cc().studioDraftCancel?.(); setSt({ phase: "cancelled" }); };
  return (
    <div className="fg-draft fg-scrolls" data-testid="studio-draft" data-phase={st.phase} role="status" aria-live="polite">
      <div className="fg-draft-head">
        <span className="fg-draft-title">Draft preview</span>
        {st.phase === "waiting" && <button type="button" className={buttonClass("compact")} onClick={cancel} data-testid="studio-draft-cancel">Cancel</button>}
        {st.phase !== "waiting" && <button type="button" className="fg-icon-button fg-icon-button--bare" onClick={() => setSt({ phase: "idle" })} aria-label="Close the draft preview" title="Close"><X size={14} /></button>}
      </div>
      {st.phase === "waiting" && <p>Making a quick draft with {st.for}. It waits behind any real job and never holds one up.</p>}
      {st.phase === "cancelled" && <p>Draft cancelled.</p>}
      {st.phase === "error" && <p className="fg-draft-error">{st.error}</p>}
      {st.phase === "done" && st.res.image && (
        <>
          <img src={st.res.image} alt="Draft preview of the current prompt" data-testid="studio-draft-image" />
          <p data-testid="studio-draft-caption">
            {st.res.draft ? `${st.res.draft.steps} of ${st.res.draft.fullSteps} steps, ${st.res.draft.width}x${st.res.draft.height}` : "Draft"}
            {st.res.timing?.totalMs != null ? `, ${(st.res.timing.totalMs / 1000).toFixed(1)} s` : ""}{st.res.cached ? " (seen before)" : ""}. Generate makes the full picture with the same settings.
          </p>
        </>
      )}
    </div>
  );
}
