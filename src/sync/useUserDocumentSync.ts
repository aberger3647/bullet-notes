import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PersistedState } from '../state/types';
import { readOfflineDocumentCache, type LocalDocument } from '../lib/offlineDocumentCache';
import { fetchUserDocument, persistUserDocument } from './userDocumentApi';
import { SAVE_DEBOUNCE_MS, type SyncConnectionStatus } from './syncTypes';

type UseUserDocumentSyncOptions = {
  document: PersistedState;
  cached: LocalDocument | null;
  enabled: boolean;
  onHydrate: (payload: LocalDocument, keepUndo?: boolean) => void;
  onFirstVisit: () => PersistedState | null;
};

export type SaveIssue = 'unverified' | 'recovered' | 'failed';

async function fetchCloudCopy(): Promise<PersistedState | null> {
  const doc = await fetchUserDocument();
  return doc?.tree?.length ? {
    tree: doc.tree,
    zoomPath: doc.zoom_path ?? [],
    settings: doc.settings ?? { hideCompleted: false, theme: 'light' },
  } : null;
}

// The database can return JSON object keys in a different order.
function matches(a: PersistedState, b: PersistedState) {
  const fields = ['tree', 'id', 'text', 'completed', 'children', 'shareToken', 'zoomPath', 'settings', 'hideCompleted', 'theme'];
  return JSON.stringify(a, fields) === JSON.stringify(b, fields);
}

export function useUserDocumentSync({
  document,
  cached,
  enabled,
  onHydrate,
  onFirstVisit,
}: UseUserDocumentSyncOptions) {
  const [status, setStatus] = useState<SyncConnectionStatus>(enabled ? 'loading' : 'idle');
  const [saveIssue, setIssue] = useState<SaveIssue>();
  const [cloudCopy, setCloudCopy] = useState<PersistedState | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [saved, setSaved] = useState<PersistedState>();
  const hydrated = status === 'connected' || status === 'offline';

  // The reducer normalizes the loaded settings and zoom path. Capture that first
  // render as the baseline so opening a document never schedules an upload.
  if (hydrated && !saved) setSaved(document);
  const pending = hydrated && (!!saveIssue || document !== saved);
  const issue = saveIssue ?? (status === 'offline' && pending ? 'unverified' : undefined);

  // A callback from an older draft, conflict or signed-out editor must be inert.
  const decision = useMemo(() => enabled && pending ? { document, issue, cloudCopy } : null,
    [enabled, pending, document, issue, cloudCopy]);
  const active = useRef<typeof decision>(null);
  useLayoutEffect(() => {
    active.current = decision;
    return () => { active.current = null; };
  }, [decision]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const remote = await fetchCloudCopy();
        if (cancelled) return;
        // Unscoped history from older builds is only usable alongside a
        // verified matching cloud document, never as an offline draft.
        const previous = cached ?? (remote ? readOfflineDocumentCache() : null);
        if (previous && remote && matches(previous, remote)) {
          onHydrate(previous);
        } else if (cached?.pending) {
          // A differing server version must not be overwritten by a background timer.
          onHydrate(cached);
          setIssue('recovered');
          setCloudCopy(remote);
        } else if (remote) {
          onHydrate(remote);
        } else {
          const initial = onFirstVisit();
          if (initial) {
            onHydrate(initial);
            // A legacy import is the one first visit that needs a save.
            setSaved(initial);
          } else {
            onHydrate({ tree: [], zoomPath: [], settings: { hideCompleted: false, theme: 'light' } });
          }
        }
        setStatus('connected');
      } catch {
        if (cancelled) return;
        if (!cached) {
          setStatus('error');
          return;
        }
        onHydrate(cached);
        if (cached.pending) setIssue('unverified');
        setStatus('offline');
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, cached, onHydrate, onFirstVisit]);

  const flushSave = useCallback(async () => {
    if (!decision || active.current !== decision || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      if (decision.issue === 'unverified') {
        // Compare against what is on screen when the read finishes. A match
        // with an earlier draft cannot authorize uploading the newer one.
        const remote = await fetchCloudCopy();
        const latest = active.current;
        if (latest?.issue !== 'unverified') return;
        if (!remote || !matches(latest.document, remote)) {
          setCloudCopy(remote);
          setIssue('recovered');
          setStatus('connected');
          return;
        }
        setSaved(latest.document);
      } else {
        await persistUserDocument(decision.document);
        // Further typing during the write stays pending.
        setSaved(decision.document);
      }
      setCloudCopy(null);
      setIssue(undefined);
      setStatus('connected');
    } catch {
      if (decision.issue !== 'unverified') {
        // A write may have reached the server even if its response was lost.
        setCloudCopy(null);
        setIssue('failed');
      }
      if (decision.issue === 'unverified' || !navigator.onLine) setStatus('offline');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [decision]);

  useEffect(() => {
    if (!pending || saving || issue) return;
    const timer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    window.addEventListener('beforeunload', flushSave);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('beforeunload', flushSave);
    };
  }, [pending, saving, issue, flushSave]);

  const openCloudCopy = useCallback(() => {
    if (!decision?.cloudCopy || active.current !== decision || inFlight.current) return;
    active.current = null;
    onHydrate(decision.cloudCopy, true);
    setCloudCopy(null);
    setSaved(undefined);
    setIssue(undefined);
  }, [decision, onHydrate]);

  return { status, hydrated, pending, saving, issue, flushSave, openCloudCopy: cloudCopy ? openCloudCopy : undefined };
}
