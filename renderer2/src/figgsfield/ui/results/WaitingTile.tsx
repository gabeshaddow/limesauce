// A picture or video that is still being made: what it waits for, how long it has taken, and Cancel.
import { useState } from "react";

import { cc, type StudioActiveJob } from "../../../lib/api";
import { cancelMessage } from "../../../lib/studioCancel";
import { chatNote, waitLine } from "../../../lib/studioWait";
import { usePoll, useTicker } from "../../../lib/visibility";
import type { RunFacts } from "../../core/runRows";
import { cancelRun, isInLine } from "../../core/runs";
import { Button } from "../controls";
import { clock } from "./resultText";
import "./grid.css";

export function WaitingTile({ facts, runId, tight }: { facts: RunFacts; art: string; runId?: string; tight: boolean }) {
  const [job, setJob] = useState<StudioActiveJob | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [problem, setProblem] = useState("");
  const [chat, setChat] = useState<"as-is" | "stopping" | "stopped">("as-is");
  const seconds = (useTicker(1000) - facts.createdAt) / 1000;

  usePoll(async () => {
    try {
      const jobs = await cc().studioActive?.();
      if (jobs) setJob(jobs.find((one) => one.jobId === runId) ?? null);
    } catch { /* the next look may work */ }
  }, 2000, !!runId);

  const cancel = async () => {
    if (!runId) return;
    setProblem("");
    setCancelling(true);
    const answer = await cancelRun(runId);
    if (answer.ok) return; // the page swaps this tile
    setCancelling(false);
    setProblem(cancelMessage(answer));
  };

  const picturesFirst = async () => {
    setProblem("");
    setChat("stopping");
    const answer = await cc().studioPicturesFirst?.().catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    setChat(answer?.ok ? "stopped" : "as-is");
    if (!answer?.ok) setProblem(answer?.error || "The chat model could not be stopped.");
  };

  const stopping = cancelling || !!job?.cancelling;
  const inLine = !!runId && isInLine(runId);
  const line = stopping ? "Cancelling" : inLine ? "Waiting for the video before it" : waitLine(job?.wait) || "Rendering";
  // A small tile has room for one of the two.
  const note = stopping || inLine || (tight && problem) ? null : chatNote(chat === "stopped" ? "first" : job?.chat, seconds);

  return (
    <div className="fg-tile fg-wait" role="status" aria-label={`${facts.modelLabel} rendering`} data-tight={tight || undefined}>
      <span className="fg-wait-line">{line}</span>
      {/* A timer is not read out every second, as a plain part of a status would be. */}
      <span className="fg-wait-clock" role="timer">{clock(seconds)}</span>
      {note && <span className="fg-wait-note">{note.text}</span>}
      {note?.button && cc().studioPicturesFirst && (
        <Button
          look="small"
          title="Stops the chat model until your pictures are done. A job that is using it may fail."
          aria-busy={chat === "stopping"}
          onClick={() => { if (chat !== "stopping") void picturesFirst(); }}
        >
          {chat === "stopping" ? "Stopping the chat model" : "Pictures first"}
        </Button>
      )}
      {problem && <span className="fg-wait-problem" role="alert" title={problem}>{problem}</span>}
      {runId && (
        <button type="button" className="fg-wait-cancel" aria-label={`Cancel ${facts.modelLabel} run`} disabled={stopping} onClick={() => void cancel()}>
          {stopping ? "Cancelling" : "Cancel"}
        </button>
      )}
    </div>
  );
}
