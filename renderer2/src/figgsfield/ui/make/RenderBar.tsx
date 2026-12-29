/* The line over the prompt bar while something is made: the step when the engine tells one, else what it is waiting for. */
import { useState } from "react";
import { cc, type ComfyProgress, type StudioActiveJob } from "../../../lib/api";
import { startingLine } from "../../../lib/studioWait";
import { usePoll } from "../../../lib/visibility";
import { timeLeft, useRenderProgress } from "../../core/progress";
import "./make-bar.css";

/** "Rendering, step 4 of 20". */
export const renderLine = ({ step, max }: ComfyProgress): string => (step != null && max ? `Rendering, step ${step} of ${max}` : "Rendering");

export function RenderBar({ ids }: { ids: readonly string[] }) {
  const progress = useRenderProgress();
  const [jobs, setJobs] = useState<StudioActiveJob[] | null>(null);
  const { step, max } = progress;
  const known = step != null && !!max;
  usePoll(async () => {
    try {
      setJobs((await cc().studioActive?.()) ?? null);
    } catch {
      setJobs(null);
    }
  }, 2000, !known);

  const left = known ? timeLeft(progress.etaSec) : null;
  const percent = known ? Math.min(100, Math.max(0, progress.pct ?? Math.round((step / max) * 100))) : undefined;
  const line = known ? renderLine(progress) : startingLine(jobs, [...ids], Date.now(), progress.phase === "running" ? "Working" : undefined);
  return (
    <div className="fg-render" role="progressbar" aria-label="Render progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={left ? `${line}, ${left} left` : line}>
      <p>
        <i aria-hidden />
        <span>{line}</span>
        {left && <b>{left} left</b>}
      </p>
      <div className="fg-render-track" data-unknown={known ? undefined : true}>
        <div style={known ? { width: `${percent}%` } : undefined} />
      </div>
    </div>
  );
}
