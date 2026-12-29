// The words and files a person has put in, one set for pictures and one for videos, kept between launches. The names of the saved
// things and their fields hold people's work: never change them. This file stays small and knows no models: the first screen of the
// app loads it, so that other pages can fill in a prompt.
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import { persist } from "zustand/middleware";
import type { MakeKind, PickedInput } from "./kinds.ts";
import { fixMediaDeep, onMediaPort } from "../../lib/mediaUrl.ts";
import { savedJson } from "./storage.ts";

export interface WordsState { text: string; write(text: string): void }
export interface InputsState { items: PickedInput[]; attach(input: PickedInput): void; detach(id: string): void }
export type SavedStore<T> = UseBoundStore<StoreApi<T>>;

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** persist's merge. `read` takes what is usable out of a saved record, so a broken field falls back to its start value. */
export const reading = <T extends object>(read: (saved: Record<string, unknown>) => Partial<T>) =>
  (saved: unknown, now: T): T => (isRecord(saved) ? { ...now, ...read(saved) } : now);

const wordsStore = (name: string): SavedStore<WordsState> => create<WordsState>()(persist((set) => ({
  text: "",
  write: (text) => set((s) => (s.text === text ? s : { text })),
}), {
  name,
  storage: savedJson(),
  partialize: ({ text }) => ({ text }),
  merge: reading<WordsState>(({ text }) => (typeof text === "string" ? { text } : {})),
}));

const isInput = (value: unknown): value is PickedInput =>
  isRecord(value) && [value.id, value.url, value.role].every((field) => typeof field === "string");

const inputsStore = (name: string): SavedStore<InputsState> => create<InputsState>()(persist((set) => ({
  items: [],
  attach: (input) => set((s) => ({ items: [...s.items, input] })),
  detach: (id) => set((s) => (s.items.some((item) => item.id === id) ? { items: s.items.filter((item) => item.id !== id) } : s)),
}), {
  name,
  storage: savedJson(),
  // A blob: link is dead after a restart.
  partialize: ({ items }) => ({ items: items.filter((item) => !item.url.startsWith("blob:")) }),
  merge: reading<InputsState>(({ items }) => (Array.isArray(items) ? { items: items.filter(isInput) } : {})),
}));

export const usePictureWords = wordsStore("openhiggsfield.imagePrompt.v1");
export const useVideoWords = wordsStore("openhiggsfield.videoPrompt.v1");
export const usePictureInputs = inputsStore("openhiggsfield.imageMedia.v1");
export const useVideoInputs = inputsStore("openhiggsfield.videoMedia.v1");

/* Attached files load before the app knows this launch's media port, so their links are put right once it does. */
onMediaPort(() => {
  for (const store of [usePictureInputs, useVideoInputs]) {
    const { items } = store.getState(), fixed = fixMediaDeep(items);
    if (fixed !== items) store.setState({ items: fixed });
  }
});

/** The store of one kind. A hook as well, but only where `kind` cannot change between renders. */
export const wordsOf = (kind: MakeKind): SavedStore<WordsState> => (kind === "video" ? useVideoWords : usePictureWords);
export const inputsOf = (kind: MakeKind): SavedStore<InputsState> => (kind === "video" ? useVideoInputs : usePictureInputs);

/** One picture becomes the reference for pictures and for videos: every older reference goes, other slots stay. */
export function setReferenceEverywhere(url: string): void {
  for (const store of [usePictureInputs, useVideoInputs])
    store.setState((s) => ({ items: [...s.items.filter((item) => item.role !== "reference"), { id: crypto.randomUUID(), url, role: "reference" }] }));
}
