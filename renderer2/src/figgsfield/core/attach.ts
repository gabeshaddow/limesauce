// Rules for attached files: which one is used, what the page says about it, and what the engine gets.
import type { StudioInput } from "../../lib/api.ts";
import type { InputSlot, PickedInput } from "./kinds.ts";

/** Some models can open and finish on exact pictures. An end frame always means that; a start frame alone does too, unless a
    reference or a clip is attached. */
export function runsOnFrames(has: (role: InputSlot) => boolean, takesEnd: boolean): boolean {
  return takesEnd && (has("end") || (has("start") && !has("reference") && !has("video")));
}

/** Without exact frames the local engines take one picture. With both attached, the reference is the one that is used. */
export function usedPicture(inputs: Partial<Record<InputSlot, PickedInput[]>>): PickedInput | undefined {
  return inputs.reference?.[0] ?? inputs.start?.[0];
}

/** Shown above the prompt before the run, when one of the attached pictures will not be used. */
export function pictureNote(items: PickedInput[], slots: readonly InputSlot[]): string | null {
  const has = (role: InputSlot) => slots.includes(role) && items.some((item) => item.role === role);
  if (has("end") && (has("reference") || has("video")))
    return "With an end frame, only the start and end frames are used. The reference and the clip will not be used. Remove the end frame to use them.";
  return has("reference") && has("start")
    ? "Only one picture can be used per run. The reference will be used, the start frame will not. Remove the reference to use the start frame."
    : null;
}

/** Shown above the prompt when the attached pictures are the exact first and last frame. */
export function framesHint(items: PickedInput[], slots: readonly InputSlot[], loop = false): string | null {
  const has = (role: InputSlot) => slots.includes(role) && items.some((item) => item.role === role);
  if (!runsOnFrames(has, slots.includes("end")) || pictureNote(items, slots)) return null;
  if (!has("end")) return "The video opens on the start frame. Add an end frame to choose how it finishes.";
  const text = has("start")
    ? "The video opens on the start frame and finishes on the end frame. Both are cropped to the shape you pick."
    : "The video finishes on the end frame. It is cropped to the shape you pick.";
  return loop ? `${text} Seamless loop is not used with an end frame.` : text;
}

/** Other pages, and other models, attach a picture as the reference. A model that only has a start picture takes the
    newest of the two as that, so a picture just sent is the one that is used. What is stored stays as it was, for the
    model picked next. */
export function fitSlots(items: PickedInput[], needsPicture: boolean | undefined): PickedInput[] {
  if (!needsPicture) return items;
  const loose = (item: PickedInput) => item.role === "start" || item.role === "reference";
  const newest = items.filter(loose).pop();
  return items.flatMap((item) => (!loose(item) ? [item] : item === newest ? [{ ...item, role: "start" as const }] : []));
}

/** Shown above the prompt, and the reason a run does not start, while a model that works from a picture has none to start on. */
export function startPictureNote(needsPicture: boolean | undefined, has: (role: InputSlot) => boolean): string | null {
  return needsPicture && !has("start") ? "This model turns a picture into a video. Add a start picture first." : null;
}

const ENDINGS: Record<string, string> = {
  "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

/** What the engine gets for one attached file: the bytes of an upload, or the link of an earlier result, whose file it finds itself. */
export function engineFile(input: PickedInput | undefined): StudioInput | null {
  if (!input) return null;
  const { url } = input;
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url)) return { url };
  // No pattern over the whole link: an upload can be 200 MB of text.
  const comma = url.indexOf(",");
  const head = /^data:([^;,]*)(?:;[^,]*)?;base64$/.exec(url.slice(0, Math.max(0, comma)));
  if (head && url.length > comma + 1) return { name: `studio-ref-${Date.now()}.${ENDINGS[head[1]!.toLowerCase()] ?? "jpg"}`, dataBase64: url.slice(comma + 1) };
  throw new Error(`The attached ${input.role === "video" ? "video" : "picture"} could not be read, so nothing was made. Remove it and pick it again.`);
}
