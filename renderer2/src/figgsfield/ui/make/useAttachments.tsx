/* The files attached to the prompt, and the shelf of files picked from this PC earlier. */
import { useCallback, useEffect, useRef, useState } from "react";
import { inputsOf, usePictureInputs, useVideoInputs } from "../../core/choices";
import type { InputSlot, MakeKind, PickedInput, StudioModel } from "../../core/kinds";
import { SLOTS, slotsOf } from "../../core/labels";
import { fileKind, joinShelves, loadShelf, putOnShelf, readPickedFile, saveShelf, type ShelfFile } from "../../core/shelf";
import { fillSlot, readInputs, wrongFile } from "./inputRules";

export interface Attachments {
  /** The files this model will use. Others stay saved for the model picked next. */
  items: PickedInput[];
  slots: InputSlot[];
  /** Files each slot may hold. */
  room: Partial<Record<InputSlot, number>>;
  uploading: boolean;
  /** Reads files, puts them on the shelf, and gives their links there. */
  addFiles(files: File[], slot: InputSlot): Promise<string[]>;
  addUrl(url: string, name: string, kind: MakeKind): Promise<string>;
  shelf: ReadonlyArray<{ id: string; url: string; kind: MakeKind; name: string }>;
  /** Makes these links, in order, the whole content of the slot. A link that was there keeps its record. */
  setSlot(slot: InputSlot, urls: readonly string[]): void;
  remove(id: string): void;
  /** "" or why a file could not be used. */
  problem: string;
}

/** Read once. Until then nothing is written, or an empty list would take the place of the saved one. */
function useShelf() {
  const [files, setFiles] = useState<ShelfFile[]>([]);
  const now = useRef(files);
  const loaded = useRef(false);
  const show = (next: ShelfFile[]) => {
    now.current = next;
    setFiles(next);
  };
  useEffect(() => {
    let here = true;
    void loadShelf().then((saved) => {
      if (!here) return;
      const early = now.current;
      loaded.current = true;
      show(early.length ? joinShelves(saved, early) : saved);
      if (early.length) void saveShelf(now.current);
    });
    return () => {
      here = false;
    };
  }, []);
  const put = useCallback((url: string, name: string, kind: MakeKind) => {
    show(putOnShelf(now.current, { id: crypto.randomUUID(), url, name, kind, createdAt: Date.now() }));
    if (loaded.current) void saveShelf(now.current);
    return url;
  }, []);
  return { files, put };
}

export function useAttachments(model: StudioModel): Attachments {
  const pictures = usePictureInputs((s) => s.items);
  const videos = useVideoInputs((s) => s.items);
  const { used } = readInputs(model.surface === "image" ? pictures : videos, model.roles, model.needsPicture);
  const { files, put } = useShelf();
  const [reading, setReading] = useState(0);
  const [problem, setProblem] = useState("");

  /* An upload can end after the person went on, so a change starts from what is attached at that moment. */
  const change = (step: (items: PickedInput[]) => PickedInput[]) => {
    const store = inputsOf(model.surface);
    const next = step(readInputs(store.getState().items, model.roles, model.needsPicture).all);
    store.setState({ items: next });
  };

  return {
    items: used,
    slots: slotsOf(model),
    room: model.roles,
    uploading: reading > 0,
    shelf: files,
    problem,
    async addFiles(picked, slot) {
      setProblem("");
      setReading((n) => n + 1);
      const urls: string[] = [];
      for (const file of picked) {
        try {
          const wrong = wrongFile(file.type, SLOTS[slot].holds);
          if (wrong) throw new Error(wrong);
          urls.push(put(await readPickedFile(file), file.name, file.type ? fileKind(file) : SLOTS[slot].holds));
        } catch (e) {
          setProblem(e instanceof Error ? e.message : String(e));
        }
      }
      setReading((n) => n - 1);
      return urls;
    },
    addUrl: async (url, name, kind) => put(url, name, kind),
    setSlot: (slot, urls) => change((items) => fillSlot(items, slot, urls)),
    remove: (id) => change((items) => items.filter((item) => item.id !== id)),
  };
}
