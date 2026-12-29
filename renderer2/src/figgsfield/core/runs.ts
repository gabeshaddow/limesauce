// Runs of this window: starting one, sending it to the engine, waiting for it and cancelling it.
// They belong to the window, not to the page: leaving the page stops nothing and forgets nothing.
import words from "../../../../config/studio-words.json" with { type: "json" };
import { cc } from "../../lib/api.ts";
import type { StudioCancelResult, StudioGeneratePayload } from "../../lib/api.ts";
import { PRESET_KEYS } from "../../lib/modelPresets.ts";
import { getRemixPin, withPin } from "../../lib/remix.ts";
import type { RemixPin } from "../../lib/remix.ts";
import { engineFile, runsOnFrames, usedPicture } from "./attach.ts";
import { usePick } from "./choices.ts";
import type { InputSlot, RunRequest, StudioModel } from "./kinds.ts";
import { MODEL_GONE, modelById } from "./models.ts";
import { CANCELLED } from "./runRows.ts";

export type RunResult =
  | { status: "completed"; urls: string[] }
  | { status: "failed"; error: string };

const NO_REASON = "The picture maker stopped without saying why.";
const NO_FILE = "The picture maker finished but gave no file back.";
const NOT_CONNECTED = "The picture maker is not connected to this window. Restart LimeSauce and try again.";

/** Every run this window knows. Null: not finished. */
const results = new Map<string, RunResult | null>();
const waiting = new Map<string, Set<(result: RunResult) => void>>();
/** Videos that wait for their turn. */
const inLine = new Set<string>();
/** Runs the person cancelled. */
const dropped = new Set<string>();
/** Ends when the last video in line has ended. Null while no video runs. */
let lastVideo: Promise<unknown> | null = null;

const entry = (runId: string) => results.get(runId);
const failed = (error: string): RunResult => ({ status: "failed", error });

/** Sets how a run ended and wakes whoever waits for it. The first ending counts. */
function settle(runId: string, result: RunResult): void {
  if (entry(runId)) return;
  results.set(runId, result);
  const wake = waiting.get(runId);
  waiting.delete(runId);
  wake?.forEach((tell) => tell(result));
}

/** Undefined for a run this window neither started nor took over; null while it is not finished. */
export const runResult = (runId: string): RunResult | null | undefined => entry(runId);
export const isOwnRun = (runId: string): boolean => results.has(runId);
/** True while a video waits for the one before it. */
export const isInLine = (runId: string): boolean => inLine.has(runId);
/** Ends a run an earlier session left open. Does nothing when this window already knows the run. */
export function adoptResult(runId: string, result: RunResult): void {
  if (!results.has(runId)) settle(runId, result);
}

/** Resolves when the run has ended, however long that takes: the main process watches the engine and says so when it hangs. */
export function waitForRun(runId: string, signal?: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new DOMException("No longer waiting for this run.", "AbortError"));
    if (signal?.aborted) return aborted();
    const ended = entry(runId);
    if (ended) return resolve(ended);
    const line = waiting.get(runId) ?? new Set();
    waiting.set(runId, line);
    const stop = () => { line.delete(tell); aborted(); };
    const tell = (result: RunResult) => { signal?.removeEventListener("abort", stop); resolve(result); };
    line.add(tell);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Hands the request over and answers at once with its id. */
export async function startRun(request: RunRequest): Promise<string> {
  const model = modelById(request.modelId);
  if (!model) throw new Error(MODEL_GONE);
  const runId = `local-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
  // Noted now: a video can wait for minutes while the person sets up the next idea.
  const loop = usePick.getState().seamlessLoop, pin = getRemixPin();
  results.set(runId, null);
  const go = () => {
    void send(runId, request, model, loop, pin).then((result) => settle(runId, result));
    return waitForRun(runId);
  };
  if (model.surface === "image") {
    void go(); // ComfyUI has a line of its own for pictures.
    return runId;
  }
  // Two videos at once are too much for one graphics card.
  if (lastVideo) inLine.add(runId);
  const turn: Promise<unknown> = (lastVideo ?? Promise.resolve()).then(() => {
    inLine.delete(runId);
    return entry(runId) ? undefined : go();
  });
  lastVideo = turn;
  void turn.then(() => { if (lastVideo === turn) lastVideo = null; });
  return runId;
}

/** Puts one run to the engine and reads its answer. Never rejects. The engine's own words are passed on as they are. */
async function send(runId: string, request: RunRequest, model: StudioModel, loop: boolean, pin: RemixPin | null): Promise<RunResult> {
  try {
    if (!cc().studioGenerate) return failed(NOT_CONNECTED);
    const reply = await cc().studioGenerate(payloadOf(runId, request, model, loop, pin));
    if (dropped.has(runId) || reply?.cancelled) return failed(CANCELLED);
    if (!reply?.ok || !reply.record) return failed(reply?.error || NO_REASON);
    const media = reply.record.media ?? [];
    if (!media.length) return failed(NO_FILE);
    return { status: "completed", urls: (media[0]!.type === "video" ? media.slice(0, 1) : media).map((file) => file.url) };
  } catch (e) {
    return failed(dropped.has(runId) ? CANCELLED : (e instanceof Error && e.message) || NO_REASON);
  }
}

function payloadOf(runId: string, { words: asked, inputs, dials, change }: RunRequest, model: StudioModel, loop: boolean, pin: RemixPin | null) {
  const has = (slot: InputSlot) => !!inputs[slot]?.length;
  const frames = runsOnFrames(has, !!model.roles.end);
  const look = Object.fromEntries(PRESET_KEYS.filter((key) => dials[key] !== undefined).map((key) => [key, dials[key]]));
  const payload: StudioGeneratePayload & { settings: Record<string, unknown> } = {
    id: model.id,
    prompt: loop && model.surface === "video" && !(frames && has("end")) ? withSeamlessLoop(asked) : asked,
    image: engineFile(frames ? inputs.start?.[0] : usedPicture(inputs)),
    video: frames ? null : engineFile(inputs.video?.[0]),
    ...(frames && { frames, lastImage: engineFile(inputs.end?.[0]) }),
    aspectRatio: typeof dials.aspectRatio === "string" ? dials.aspectRatio : undefined,
    duration: typeof dials.duration === "number" ? dials.duration : undefined,
    jobId: runId, // Cancel, and Jobs and History, find this very run by it.
    ...(change ? { edit: change, settings: {} } : { settings: withPin(model.id, look, pin) }),
  };
  return payload;
}

/** Cancel one run: a waiting one never starts, a running one is stopped in ComfyUI by its own id. Never touches others. */
export async function cancelRun(runId: string): Promise<StudioCancelResult> {
  if (entry(runId)) return { ok: true, state: "not-in-queue" };
  dropped.add(runId);
  if (inLine.delete(runId)) {
    settle(runId, { status: "failed", error: CANCELLED });
    return { ok: true, state: "before-queue" };
  }
  let reply: StudioCancelResult | undefined;
  if (typeof cc().studioCancel !== "function") reply = { ok: false, error: "Cancel is not available in this version of the app" };
  else try { reply = await cc().studioCancel!(runId); } catch (e) { reply = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  // Nothing is running under this id (an earlier session's tile): clear it.
  const gone = !reply?.ok && /not running any more/i.test(String(reply?.error || ""));
  if (reply?.ok || gone) {
    // The engine answers the generate call with cancelled; end the tile now either way.
    settle(runId, { status: "failed", error: CANCELLED });
    return gone ? { ok: true, state: "not-in-queue" } : reply!;
  }
  dropped.delete(runId);
  return reply ?? { ok: false, error: "no answer" };
}

/* A seamless-loop run asks for a clip whose last frame returns to the first. The instruction is added when the run is
   sent, not written into the person's own words. The words are shared with the chat (chat-tools.cjs withLoop). */
export function withSeamlessLoop(prompt: string): string {
  const base = prompt.trim();
  if (base.includes(words.seamlessLoop)) return base;
  return base ? `${base}\n\n${words.seamlessLoop}` : words.seamlessLoop;
}
