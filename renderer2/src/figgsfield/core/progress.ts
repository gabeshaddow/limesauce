// Live progress of the picture maker.
import { useEffect, useState } from "react";
import { cc } from "../../lib/api.ts";
import type { ComfyProgress } from "../../lib/api.ts";

const IDLE: ComfyProgress = { active: false, phase: "idle", step: null, max: null, pct: null, etaSec: null, promptId: null, updatedAt: null };

/** Live progress of the picture maker, for the life of the component. */
export function useRenderProgress(): ComfyProgress {
  const [now, setNow] = useState(IDLE);
  useEffect(() => {
    let quiet = false; // True once the first answer would be old news, or the component is gone.
    const stop = cc().onStudioProgress?.((news) => { quiet = true; setNow(news); });
    void (async () => {
      try {
        const first = await cc().studioProgress?.();
        if (!quiet && typeof first?.phase === "string") setNow(first);
      } catch { /* stays idle */ }
    })();
    return () => { quiet = true; stop?.(); };
  }, []);
  return now;
}

/** "~45s", "~2m 10s", or null when there is nothing to say. */
export function timeLeft(seconds: number | null): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return null;
  const whole = Math.ceil(seconds), minutes = Math.floor(whole / 60), rest = whole % 60;
  if (!minutes) return `~${rest}s`;
  return rest ? `~${minutes}m ${rest}s` : `~${minutes}m`;
}
