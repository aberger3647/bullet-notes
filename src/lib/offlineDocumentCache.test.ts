import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readOfflineDocumentCache, createBackupWriter } from './offlineDocumentCache';
import type { PersistedState } from '../state/types';

const payload: PersistedState = {
  tree: [{ id: 'a', text: 'hello', completed: false, children: [] }],
  zoomPath: [],
  settings: { hideCompleted: false, theme: 'light' },
};

describe('offlineDocumentCache', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns null when nothing has been cached', () => {
    expect(readOfflineDocumentCache()).toBeNull();
  });

  it('round-trips a written payload', () => {
    const save = createBackupWriter();
    expect(save(payload)).toBe('saved');
    expect(readOfflineDocumentCache()).toEqual(payload);
  });

  it('returns null for malformed cached data', () => {
    localStorage.setItem('bullet-notes:v1:offline-cache', 'not json');
    expect(readOfflineDocumentCache()).toBeNull();
  });

  // Two storage areas × two keys. Exercise every subset of blocked writes.
  const failures = ['none', 'document', 'history', 'both'];
  const cases = failures.flatMap(local => failures.map(tab => ({ local, tab })));
  it.each(cases)('recovers and retries with local=$local and session=$tab blocked', ({ local, tab }) => {
    const save = createBackupWriter('scratch');
    const old = { tree: payload.tree, zoomPath: [] };
    const history = { past: [old], future: [] };
    const latest = { ...payload, tree: [{ ...payload.tree[0]!, text: 'new' }], history, pending: true };
    const prior = { ...payload, history: { past: [], future: [old] } };
    save(prior);
    const original = Storage.prototype.setItem;
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      const part = key.includes(':history') ? 'history' : 'document';
      const failure = this === localStorage ? local : tab;
      if (part === failure || failure === 'both') throw Error('write failed');
      original.call(this, key, value);
    });
    const complete = local === 'none' || tab === 'none';
    const documentOnly = local === 'history' || tab === 'history';
    expect(save(latest)).toBe(local === 'none' ? 'saved' : complete ? 'tab' : 'failed');
    const recovered = complete ? latest : documentOnly ? { ...latest, history: undefined } : prior;
    expect(readOfflineDocumentCache('scratch')).toEqual(recovered);
    blocked.mockRestore();
    expect(save(latest)).toBe('saved');
    expect(readOfflineDocumentCache('scratch')).toEqual(latest);
    expect(sessionStorage.length).toBe(0);
  });

  it('never pairs a previous redo with a newer document when all history writes fail', () => {
    const save = createBackupWriter('scratch');
    save({ ...payload, history: { past: [], future: [{ tree: payload.tree, zoomPath: [] }] } });
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.includes(':history')) throw Error('full');
      original.call(this, key, value);
    });
    const edited = { ...payload, tree: [{ ...payload.tree[0]!, text: 'new' }] };
    expect(save({ ...edited, history: { past: [], future: [] } })).toBe('failed');
    expect(readOfflineDocumentCache('scratch')).toEqual(edited);
  });

  it('rejects malformed snapshots and duplicate ids without discarding valid text', () => {
    for (const invalid of [null, {}, { tree: [], zoomPath: [] }, { ...payload, tree: [...payload.tree, ...payload.tree] }]) {
      localStorage.setItem('bullet-notes:v1:offline-cache', JSON.stringify(payload));
      localStorage.setItem('bullet-notes:v1:history', JSON.stringify({ past: [invalid], future: [] }));
      expect(readOfflineDocumentCache()).toEqual(payload);
      localStorage.setItem('bullet-notes:v1:offline-cache', JSON.stringify(invalid));
      expect(readOfflineDocumentCache()).toBeNull();
    }
  });

  it.each(['replace', 'clear'])('restores cached undo after another writer can %s its history', action => {
    const save = createBackupWriter('shared');
    const history = { past: [{ tree: payload.tree, zoomPath: [] }], future: [] };
    const first = { ...payload, history };
    expect(save(first)).toBe('saved');
    if (action === 'clear') {
      localStorage.clear();
    } else {
      const otherTab = createBackupWriter('shared');
      otherTab({ ...payload, history: { past: [], future: history.past } });
    }
    const latest = { ...first, tree: [{ ...payload.tree[0]!, text: 'latest edit' }] };
    expect(save(latest)).toBe('saved');
    expect(readOfflineDocumentCache('shared')).toEqual(latest);
  });

  it('writes the current document on every input while reusing the same immutable history', () => {
    const save = createBackupWriter('scratch');
    const history = { past: [{ tree: payload.tree, zoomPath: [] }], future: [] };
    const write = vi.spyOn(Storage.prototype, 'setItem');
    for (const text of ['a', 'ab', 'abc']) save({ ...payload, tree: [{ ...payload.tree[0]!, text }], history });
    expect(write.mock.calls.filter(([key]) => key.includes(':history'))).toHaveLength(1);
    expect(write.mock.calls.filter(([key]) => key.includes(':offline-cache'))).toHaveLength(3);
    expect(readOfflineDocumentCache('scratch')?.tree[0]!.text).toBe('abc');
  });
});
