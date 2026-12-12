import { isBulletNodeShape } from '../state/treeOps';
import { MAX_HISTORY, type HistoryState, type PersistedState, type Snapshot } from '../state/types';

const CACHE_KEY = 'bullet-notes:v1:offline-cache';
const HISTORY_KEY = 'bullet-notes:v1:history';
let lastWriteTime = 0;

export type LocalDocument = PersistedState & {
  pending?: boolean;
  expanded?: string[];
  history?: HistoryState;
};
export type BackupStatus = 'saved' | 'tab' | 'failed';

// Survive SPA navigation and auth refresh when neither storage area works.
// Sign-out clears these drafts. A hard reload still needs a warning.
export const volatileCopies = new Map<string, LocalDocument>();

function validSnapshot(value: Snapshot): boolean {
  if (!Array.isArray(value?.tree) || !value.tree.length || !value.tree.every(isBulletNodeShape)) return false;
  const ids = new Set<string>();
  function unique(nodes: Snapshot['tree']): boolean {
    return nodes.every((node) => {
      if (!node.id || ids.has(node.id)) return false;
      ids.add(node.id);
      return unique(node.children);
    });
  }
  return unique(value.tree) && Array.isArray(value.zoomPath) && value.zoomPath.every(id => typeof id === 'string');
}

function readHistory(storage: Storage, key: string, id?: string): HistoryState | undefined {
  try {
    const raw = storage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.id !== id) return;
    const { past, future } = parsed;
    if (Array.isArray(past) && Array.isArray(future) && past.length + future.length <= MAX_HISTORY &&
      past.every(validSnapshot) && future.every(validSnapshot)) return { past, future };
  } catch {
    // A damaged history must not prevent recovery of the document.
  }
}

function readCopy(kind: 'localStorage' | 'sessionStorage', suffix: string) {
  try {
    const storage = window[kind];
    const raw = storage.getItem(CACHE_KEY + suffix);
    if (!raw) return;
    const { tree, zoomPath, settings, pending, expanded, historyId, savedAt } = JSON.parse(raw);
    if (!validSnapshot({ tree, zoomPath }) || typeof settings?.hideCompleted !== 'boolean' ||
      !['light', 'dark'].includes(settings.theme)) return;
    const document: LocalDocument = { tree, zoomPath, settings };
    if (typeof pending === 'boolean') document.pending = pending;
    if (Array.isArray(expanded)) document.expanded = expanded.filter(id => typeof id === 'string');
    const history = readHistory(storage, HISTORY_KEY + suffix, historyId);
    if (history) document.history = history;
    return { document, savedAt: typeof savedAt === 'number' ? savedAt : 0 };
  } catch {
    return;
  }
}

export function readOfflineDocumentCache(owner?: string): LocalDocument | null {
  const suffix = owner ? ':' + owner : '';
  const local = readCopy('localStorage', suffix);
  const tab = readCopy('sessionStorage', suffix);
  return (tab && (!local || tab.savedAt >= local.savedAt) ? tab : local)?.document ?? null;
}

// A new history receives a fresh id. If only the smaller document write succeeds,
// a stale redo stack can never be used with the new text on reload.
export function createBackupWriter(owner?: string) {
  const suffix = owner ? ':' + owner : '';
  const historyKey = HISTORY_KEY + suffix;
  let last: { storage: Storage; history: HistoryState; id: string; serialized: string } | undefined;
  return ({ history, ...document }: LocalDocument): BackupStatus => {
    lastWriteTime = Math.max(Date.now(), lastWriteTime + 1);
    for (const kind of ['localStorage', 'sessionStorage'] as const) {
      try {
        const storage = window[kind];
        // Another tab can replace or clear our history between grouped edits.
        // Reuse it only if the stored stack is still exactly the one we wrote.
        const reuse = last && last.history === history && last.storage === storage &&
          storage.getItem(historyKey) === last.serialized;
        const historyId = reuse ? last?.id : history ? crypto.randomUUID() : undefined;
        storage.setItem(CACHE_KEY + suffix, JSON.stringify({ ...document, historyId, savedAt: lastWriteTime }));
        if (history && historyId && !reuse) {
          const serialized = JSON.stringify({ ...history, id: historyId });
          storage.setItem(historyKey, serialized);
          last = { storage, history, id: historyId, serialized };
        }
        if (kind === 'localStorage') {
          try {
            sessionStorage.removeItem(CACHE_KEY + suffix);
            sessionStorage.removeItem(historyKey);
          } catch { /* Session storage can be unavailable independently. */ }
          return 'saved';
        }
        return 'tab';
      } catch {
        // Try a tab-scoped copy on quota and security errors.
      }
    }
    return 'failed';
  };
}
