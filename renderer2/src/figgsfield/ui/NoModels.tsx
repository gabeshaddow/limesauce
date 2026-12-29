// The page before there is anything that can draw: what is missing, and the button that gets it.
import { useState } from "react";
import { Download } from "lucide-react";

import starters from "../../../../config/starter-models.json";
import { GetComfy } from "../../components/GetComfy";
import { NoCardNote } from "../../components/SetupCheck";
import { useComfyGet } from "../../lib/getComfy";
import { OPEN_PAGE_EVENT } from "../../lib/kits";
import { GET_PICTURES_ROUTE } from "../../lib/studioStyles";
import { buttonClass } from "./controls";
import "./page.css";

const first = starters.models.find((model) => model.first);
const openPage = (page: string) => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: page }));

/** Why nothing can be made, in two lines. The missing program comes before everything else. */
export function missingWords(here: boolean, found: number, problem: string): [title: string, text: string] {
  if (!here) return ["Make your first picture", "Two free downloads. Then it all happens on your PC."];
  if (problem) return ["The model list could not be read", problem];
  if (!found) return ["No models on this PC yet", "A model is the file that draws your pictures. You get it once."];
  return [
    "None of your models can run here yet",
    found === 1
      ? "LimeSauce found 1 model file, but it cannot make a picture or a video here."
      : `LimeSauce found ${found} model files, but none of them can make a picture or a video here.`,
  ];
}

export function NoModels({ found, problem, onAgain }: { found: number; problem: string; onAgain(): Promise<void> }) {
  const comfy = useComfyGet();
  const [checking, setChecking] = useState(false);
  const here = !comfy || (comfy.here && !comfy.restart && comfy.job?.state !== "running");
  const [title, text] = missingWords(here, found, problem);
  const again = async () => {
    setChecking(true);
    try { await onAgain(); } finally { setChecking(false); }
  };
  return (
    <div className="fg-none fg-scrolls" data-studio-no-models>
      <div className="fg-none-box">
        <h2>{title}</h2>
        <p className="fg-none-text">{text}</p>
        {(!here || comfy?.job?.state === "done") && (
          <div data-needs-engine className="mt-2 w-full rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <GetComfy why="First: ComfyUI, the free program that draws." onReady={() => void again()} />
          </div>
        )}
        <button type="button" data-first-model data-quiet={!here || undefined} className={buttonClass("main", "fg-first-model")} onClick={() => openPage(GET_PICTURES_ROUTE)}>
          <Download size={16} aria-hidden="true" />
          {here ? "Get your first model" : "Next: your first model"}
          {first && <span>about {Math.round(first.sizeMB / 1024)} GB, free</span>}
        </button>
        <div className="fg-none-links">
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("ls:open-settings"))}>I already have models</button>
          {found > 0 && <button type="button" onClick={() => openPage("models")}>See what mine need</button>}
          <button type="button" disabled={checking} onClick={() => void again()}>{checking ? "Checking" : "Check again"}</button>
        </div>
        {here && <NoCardNote className="mx-auto mt-3 max-w-[46ch] text-center" />}
      </div>
    </div>
  );
}
