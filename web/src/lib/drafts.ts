import { createStore, del, get, set } from 'idb-keyval';

/**
 * Unsynced scene text kept on this device, so writing survives going offline, closing the tab,
 * or a failed save. Cleared once the server has the same text.
 */
export type Draft = { sceneId: string; text: string; baseVersion: number; savedAt: number };

let store: ReturnType<typeof createStore> | null | undefined;
function getStore() {
  if (store === undefined) {
    try {
      store = typeof indexedDB !== 'undefined' ? createStore('story-writer', 'drafts') : null;
    } catch {
      store = null;
    }
  }
  return store;
}

export async function loadDraft(sceneId: string): Promise<Draft | undefined> {
  const s = getStore();
  if (!s) return undefined;
  try {
    return await get<Draft>(sceneId, s);
  } catch {
    return undefined;
  }
}

export async function saveDraft(d: Draft): Promise<void> {
  const s = getStore();
  if (!s) return;
  try {
    await set(d.sceneId, d, s);
  } catch {
    /* storage full or blocked: the server save still runs */
  }
}

export async function clearDraft(sceneId: string): Promise<void> {
  const s = getStore();
  if (!s) return;
  try {
    await del(sceneId, s);
  } catch {
    /* ignore */
  }
}
