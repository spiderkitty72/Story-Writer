import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiWithBody, get, post } from '../api';
import { clearDraft, loadDraft, saveDraft } from '../lib/drafts';
import type { Scene } from '../lib/types';

export type SaveState = 'loading' | 'saved' | 'unsaved' | 'saving' | 'offline' | 'conflict' | 'error';

type Conflict = { theirs: Scene; mine: string };
const SAVE_DELAY = 1200;
const RETRY_MS = 15_000;

/**
 * Owns one scene's text: loads it, merges any unsynced draft from this device, autosaves with
 * version checks, keeps a local copy in IndexedDB until the server has it, and surfaces conflicts.
 */
export function useSceneDoc(sceneId: string, readOnly: boolean, onSaved: (s: Scene) => void) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [text, setTextState] = useState('');
  const [state, setState] = useState<SaveState>('loading');
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [error, setError] = useState('');

  const textRef = useRef('');
  const baseVersion = useRef(0);
  const lastSaved = useRef('');
  const timer = useRef<number>(undefined);
  const inFlight = useRef<Promise<void> | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const alive = useRef(true);

  const save = useCallback(
    async (force = false): Promise<void> => {
      if (readOnly) return;
      window.clearTimeout(timer.current);
      if (inFlight.current) await inFlight.current;
      const sending = textRef.current;
      if (sending === lastSaved.current && !force) {
        if (alive.current) setState('saved');
        return;
      }
      const run = (async () => {
        if (alive.current) setState('saving');
        try {
          const r = await apiWithBody<{ scene: Scene }, { scene: Scene; error: string }>('PATCH', `/api/scenes/${sceneId}`, {
            contentMd: sending,
            baseVersion: baseVersion.current,
            ...(force ? { force: true } : {}),
          });
          if (!r.ok) {
            if (alive.current) {
              setConflict({ theirs: r.data.scene, mine: textRef.current });
              setState('conflict');
            }
            return;
          }
          baseVersion.current = r.data.scene.version;
          lastSaved.current = sending;
          onSavedRef.current(r.data.scene);
          if (textRef.current === sending) {
            await clearDraft(sceneId);
            if (alive.current) setState('saved');
          } else {
            await saveDraft({ sceneId, text: textRef.current, baseVersion: baseVersion.current, savedAt: Date.now() });
            if (alive.current) setState('unsaved');
            timer.current = window.setTimeout(() => void save(), SAVE_DELAY);
          }
        } catch (err) {
          if (!alive.current) return;
          if (err instanceof ApiError && err.status === 0) {
            setState('offline');
            timer.current = window.setTimeout(() => void save(), RETRY_MS);
          } else {
            setError(err instanceof ApiError ? err.message : 'Could not save.');
            setState('error');
            timer.current = window.setTimeout(() => void save(), RETRY_MS);
          }
        }
      })();
      inFlight.current = run;
      await run;
      inFlight.current = null;
    },
    [sceneId, readOnly],
  );

  // Load scene + any local draft.
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    (async () => {
      setState('loading');
      let server: Scene | null = null;
      try {
        server = (await get<{ scene: Scene }>(`/api/scenes/${sceneId}`)).scene;
      } catch (err) {
        const draft = await loadDraft(sceneId);
        if (cancelled) return;
        if (draft && err instanceof ApiError && err.status === 0) {
          // Offline: keep writing on the local copy.
          textRef.current = draft.text;
          baseVersion.current = draft.baseVersion;
          setTextState(draft.text);
          setState('offline');
          return;
        }
        setError(err instanceof ApiError ? err.message : 'Could not load this scene.');
        setState('error');
        return;
      }
      const draft = readOnly ? undefined : await loadDraft(sceneId);
      if (cancelled) return;
      setScene(server);
      baseVersion.current = server.version;
      lastSaved.current = server.contentMd;
      if (draft && draft.text !== server.contentMd) {
        if (draft.baseVersion === server.version) {
          // Unsynced local edits on top of the latest server text: keep them and save.
          textRef.current = draft.text;
          setTextState(draft.text);
          setState('unsaved');
          void save();
        } else {
          // The server moved on while this device had unsynced edits.
          textRef.current = server.contentMd;
          setTextState(server.contentMd);
          setConflict({ theirs: server, mine: draft.text });
          setState('conflict');
        }
      } else {
        if (draft) await clearDraft(sceneId);
        textRef.current = server.contentMd;
        setTextState(server.contentMd);
        setState('saved');
      }
    })();
    const online = () => void save();
    window.addEventListener('online', online);
    return () => {
      cancelled = true;
      alive.current = false;
      window.removeEventListener('online', online);
      window.clearTimeout(timer.current);
      // Flush on leaving the scene; the draft in IndexedDB covers it if this fails.
      if (textRef.current !== lastSaved.current && !readOnly) void save();
    };
  }, [sceneId, readOnly, save]);

  const setText = useCallback(
    (t: string) => {
      textRef.current = t;
      setTextState(t);
      if (readOnly) return;
      setState((s) => (s === 'conflict' ? s : 'unsaved'));
      void saveDraft({ sceneId, text: t, baseVersion: baseVersion.current, savedAt: Date.now() });
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(), SAVE_DELAY);
    },
    [sceneId, readOnly, save],
  );

  /** Conflict: keep my text (theirs is kept as a revision on the server). */
  const keepMine = useCallback(async () => {
    if (!conflict) return;
    textRef.current = conflict.mine;
    setTextState(conflict.mine);
    // Leave baseVersion behind theirs: the forced save then makes the server keep their text as a revision.
    setConflict(null);
    await save(true);
  }, [conflict, save]);

  /** Conflict: take their text (mine is kept as a revision so nothing is lost). */
  const useTheirs = useCallback(async () => {
    if (!conflict) return;
    try {
      await post(`/api/scenes/${sceneId}/revisions`, { contentMd: conflict.mine, reason: 'conflict' });
    } catch {
      /* best effort; the draft below is cleared only after this */
    }
    textRef.current = conflict.theirs.contentMd;
    lastSaved.current = conflict.theirs.contentMd;
    baseVersion.current = conflict.theirs.version;
    setTextState(conflict.theirs.contentMd);
    setScene(conflict.theirs);
    setConflict(null);
    await clearDraft(sceneId);
    setState('saved');
    return conflict.theirs.contentMd;
  }, [conflict, sceneId]);

  /** After a revision restore or other server-side change, adopt the server copy. */
  const adopt = useCallback(
    async (s: Scene) => {
      textRef.current = s.contentMd;
      lastSaved.current = s.contentMd;
      baseVersion.current = s.version;
      setTextState(s.contentMd);
      setScene(s);
      await clearDraft(sceneId);
      setState('saved');
    },
    [sceneId],
  );

  return { scene, text, setText, state, error, conflict, keepMine, useTheirs, adopt, saveNow: () => save() };
}
