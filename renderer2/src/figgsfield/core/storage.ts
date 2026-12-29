// Where the page keeps things: localStorage and IndexedDB. A browser that refuses either one costs a save, never a crash.
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { fixMediaDeep } from "../../lib/mediaUrl.ts";

/** Small key and value store, so tests can pass their own. */
export interface AsyncBox {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}
export type TextBox = Pick<Storage, "getItem" | "setItem">;

/** localStorage, or undefined where there is none (or reading it throws). */
export function pageText(): TextBox | undefined {
  try { return globalThis.localStorage ?? undefined; } catch { return undefined; }
}

/** localStorage for zustand's persist. Links to results carry the media server's port, which can change between launches,
    so they are repaired on the way out. */
export function savedJson<T>(): PersistStorage<T> {
  return {
    getItem(name) {
      try {
        const saved: unknown = JSON.parse(pageText()?.getItem(name) || "null");
        return saved && typeof saved === "object" ? fixMediaDeep(saved as StorageValue<T>) : null;
      } catch { return null; }
    },
    setItem(name, value) {
      try { pageText()?.setItem(name, JSON.stringify(value)); } catch { /* full or refused: the page works on */ }
    },
    removeItem(name) {
      try { globalThis.localStorage?.removeItem(name); } catch { /* nothing to take away */ }
    },
  };
}

const DB = "openhiggsfield", STORE = "kv";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const ask = indexedDB.open(DB, 1);
    ask.onupgradeneeded = () => {
      if (!ask.result.objectStoreNames.contains(STORE)) ask.result.createObjectStore(STORE);
    };
    ask.onsuccess = () => resolve(ask.result);
    ask.onerror = () => reject(ask.error);
  });
}

/** One transaction. It answers when the transaction is complete, so a finished save is really on disk. */
async function inStore<R>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<R>): Promise<R> {
  const db = await openDb();
  try {
    return await new Promise<R>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
    });
  } finally {
    db.close();
  }
}

const diskBox: AsyncBox = {
  read: (key) => inStore<unknown>("readonly", (store) => store.get(key)),
  write: async (key, value) => { await inStore("readwrite", (store) => store.put(value, key)); },
};

const kept = new Map<string, unknown>();
const memoryBox: AsyncBox = {
  read: async (key) => kept.get(key),
  write: async (key, value) => { kept.set(key, value); },
};

/** IndexedDB, or a throwaway box in memory where there is none (tests). */
export function pageBox(): AsyncBox {
  return typeof indexedDB === "undefined" ? memoryBox : diskBox;
}

/** The two copies of one saved list, disk first. Whatever cannot be read, or is no list, is an empty one. */
export async function readBoth(diskKey: string, textKey: string, box: AsyncBox, text: TextBox | undefined): Promise<[unknown[], unknown[]]> {
  let disk: unknown, copy: unknown;
  try { disk = await box.read(diskKey); } catch { /* the other copy may do */ }
  try { copy = JSON.parse(text?.getItem(textKey) || "[]"); } catch { /* the other copy may do */ }
  return [Array.isArray(disk) ? fixMediaDeep(disk) : [], Array.isArray(copy) ? fixMediaDeep(copy) : []];
}

/** Writes both copies. One that fails does not stop the other. */
export async function writeBoth(diskKey: string, textKey: string, list: unknown[], box: AsyncBox, text: TextBox | undefined): Promise<void> {
  // The text copy goes first: it is done at once, also when the window is closing.
  try { text?.setItem(textKey, JSON.stringify(list)); } catch { /* full or refused */ }
  try { await box.write(diskKey, list); } catch { /* full or refused */ }
}
