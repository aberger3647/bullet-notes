import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AuthProvider } from './AuthProvider';
import { BulletList } from '../components/BulletList';
import { HistoryButtons, SaveNotice } from '../components/DocumentHistory';
import { TooltipProvider } from '../components/ui/tooltip';
import { useAppState } from '../hooks/useAppState';
import { useGlobalUndoRedo } from '../hooks/useGlobalUndoRedo';
import { downloadFile } from '../lib/downloadFile';
import { readOfflineDocumentCache } from '../lib/offlineDocumentCache';
import { SAVE_DEBOUNCE_MS } from '../sync/syncTypes';
import { fetchUserDocument, persistUserDocument } from '../sync/userDocumentApi';
import { node } from '../test/factories';
import { renderWithProvider } from '../test/renderWithProvider';

vi.unmock('../sync/useUserDocumentSync');
const identity = vi.hoisted(() => ({ user: { id: 'scratch' } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => identity }));
let authChanged: (event: string, session: null) => void;
vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: () => true,
  supabase: { auth: {
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange: (callback: typeof authChanged) => {
      authChanged = callback;
      return { data: { subscription: { unsubscribe: () => {} } } };
    },
  } },
}));
vi.mock('../sync/userDocumentApi', () => ({ fetchUserDocument: vi.fn(), persistUserDocument: vi.fn() }));
vi.mock('../sync/snapshotApi', () => ({ takeSnapshot: async () => {} }));
vi.mock('../lib/downloadFile', () => ({ downloadFile: vi.fn() }));

const hidden = node('done', [node('incomplete')], { completed: true });
const remote = {
  user_id: 'scratch', updated_at: '2026-01-01', zoom_path: [],
  settings: { hideCompleted: true, theme: 'light' as const },
  tree: [node('parent', [node('first'), hidden, node('last')]), node('other')],
};

function Editor() {
  const { dispatch, mode } = useAppState();
  useGlobalUndoRedo(dispatch, mode === 'local');
  return (
    <TooltipProvider>
      <SaveNotice />
      <HistoryButtons compact />
      <BulletList />
    </TooltipProvider>
  );
}

async function mount() {
  const app = renderWithProvider(<Editor />);
  await act(async () => {});
  return app;
}
const button = (name: string) => screen.getByRole('button', { name });
const bullets = () => screen.getAllByRole('textbox', { name: 'Bullet text' });
const texts = () => bullets().map(el => el.textContent);
const type = (index: number, text: string) => {
  const el = bullets()[index]!;
  act(() => el.focus());
  el.textContent = text;
  fireEvent.input(el);
};
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(downloadFile).mockReset();
  vi.mocked(fetchUserDocument).mockReset().mockResolvedValue(remote);
  vi.mocked(persistUserDocument).mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  identity.user = { id: 'scratch' };
  vi.useRealTimers();
});

describe('local editing with synthetic storage and a mocked document API', () => {
  it('manually downloads the current full draft even when neither storage area nor sync works', async () => {
    const { getContext } = await mount();
    expect(screen.queryByRole('button', { name: 'Download draft' })).toBeNull();
    const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('blocked'); });
    vi.mocked(persistUserDocument).mockRejectedValueOnce(Error('offline'));
    act(() => getContext().dispatch({ type: 'SET_NODE_SHARE', id: 'done', shareToken: 'synthetic-token' }));
    type(1, 'stale');
    await tick();
    type(1, 'latest');
    expect(texts()).toEqual(['parent', 'latest']);
    expect(downloadFile).not.toHaveBeenCalled();
    const download = button('Download draft');
    expect(download).toHaveAccessibleDescription(/including hidden ones/);
    vi.mocked(downloadFile).mockImplementationOnce(() => { throw Error('sensitive detail'); });
    fireEvent.click(download);
    expect(screen.getByText(/Could not start the download/)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/sensitive detail/)).toBeNull();
    type(1, 'latest Ω');
    fireEvent.click(button('Download draft'));
    expect(screen.queryByText(/Could not start the download/)).toBeNull();
    expect(downloadFile).toHaveBeenCalledTimes(2);
    expect(downloadFile).toHaveBeenLastCalledWith('honeydew-draft.json', 'application/json', JSON.stringify([
      { text: 'parent', completed: false, children: [
        { text: 'first', completed: false, children: [] },
        { text: 'done', completed: true, children: [
          { text: 'incomplete', completed: false, children: [] },
        ] },
        { text: 'last', completed: false, children: [] },
      ] },
      { text: 'latest Ω', completed: false, children: [] },
    ], null, 2));
    expect(fetchUserDocument).toHaveBeenCalledTimes(1);
    expect(persistUserDocument).toHaveBeenCalledTimes(1);
    expect(getContext().recovery.pending).toBe(true);
    expect(getContext().recovery.backupStatus).toBe('failed');
    denied.mockRestore();
    fireEvent.click(button('Retry backup'));
    await act(async () => {});
  });

  it('invalidates stale conflict actions and asks again if the draft changes during confirmation', async () => {
    const first = await mount();
    type(1, 'earlier');
    first.unmount();
    const app = await mount();
    const stale = app.getContext().recovery;
    expect(stale.openCloudCopy).toBeDefined();
    type(1, 'newer');
    act(() => stale.retryBackup());
    await act(async () => { stale.retrySave(); });
    act(() => stale.openCloudCopy!());
    expect(texts()[1]).toBe('newer');
    expect(readOfflineDocumentCache('scratch')?.tree[1]!.text).toBe('newer');
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(true);
    expect(persistUserDocument).not.toHaveBeenCalled();
    fireEvent.click(button('Open cloud copy'));
    expect(texts()[1]).toBe('newer');
    expect(button('Confirm open cloud copy')).toBeEnabled();
    type(1, 'newest');
    expect(screen.queryByRole('button', { name: 'Confirm open cloud copy' })).toBeNull();
    fireEvent.click(button('Open cloud copy'));
    fireEvent.click(button('Cancel'));
    expect(texts()[1]).toBe('newest');
    fireEvent.click(button('Open cloud copy'));
    fireEvent.click(button('Confirm open cloud copy'));
    expect(texts()[1]).toBe('other');
    fireEvent.click(button('Undo'));
    expect(texts()[1]).toBe('newest');
  });

  it.each(['open', 'replace'])('rejects a cloud %s batched with a new edit', async action => {
    const first = await mount();
    type(1, 'first');
    first.unmount();
    const app = await mount();
    const { dispatch, recovery } = app.getContext();
    await act(async () => {
      dispatch({ type: 'SET_TEXT', id: 'other', text: 'last input' });
      if (action === 'open') recovery.openCloudCopy!();
      else recovery.retrySave();
    });
    await tick();
    expect(texts()[1]).toBe('last input');
    expect(readOfflineDocumentCache('scratch')?.tree[1]!.text).toBe('last input');
    expect(app.getContext().recovery.pending).toBe(true);
    expect(persistUserDocument).not.toHaveBeenCalled();
  });

  it('never authorizes an upload when a delayed cloud check matches only an earlier draft', async () => {
    const first = await mount();
    type(1, 'checked');
    const checked = first.getContext().state.tree;
    first.unmount();
    vi.mocked(fetchUserDocument).mockRejectedValueOnce(Error('offline'));
    const app = await mount();
    let finish!: () => void;
    vi.mocked(fetchUserDocument).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ...remote, tree: checked });
    }));
    fireEvent.click(button('Check cloud copy'));
    type(1, 'during check');
    await act(async () => { finish(); });
    await tick();
    expect(texts()[1]).toBe('during check');
    expect(app.getContext().recovery.pending).toBe(true);
    expect(button('Replace cloud copy')).toBeEnabled();
    expect(persistUserDocument).not.toHaveBeenCalled();
    fireEvent.click(button('Download draft'));
    expect(vi.mocked(downloadFile).mock.calls[0]![2]).toContain('during check');
    expect(fetchUserDocument).toHaveBeenCalledTimes(3);
  });

  it('retires the old account’s retries and downloads only the active account’s outline', async () => {
    const first = await mount();
    type(1, 'private first account');
    const stale = first.getContext().recovery;
    first.unmount();
    identity.user = { id: 'second' };
    vi.mocked(fetchUserDocument).mockResolvedValueOnce({ ...remote, user_id: 'second', tree: [node('alone')] });
    vi.mocked(persistUserDocument).mockRejectedValueOnce(Error('offline'));
    await mount();
    type(0, 'second draft');
    await tick();
    await act(async () => { stale.retrySave(); });
    expect(persistUserDocument).toHaveBeenCalledTimes(1);
    expect(downloadFile).not.toHaveBeenCalled();
    fireEvent.click(button('Download draft'));
    expect(downloadFile).toHaveBeenCalledWith('honeydew-draft.json', 'application/json',
      JSON.stringify([{ text: 'second draft', completed: false, children: [] }], null, 2));
  });

  it('drops the old cloud choice when a delayed replacement fails after more typing', async () => {
    const first = await mount();
    type(1, 'before retry');
    first.unmount();
    const app = await mount();
    const previous = app.getContext().recovery;
    let fail!: () => void;
    vi.mocked(persistUserDocument).mockImplementationOnce(() => new Promise((_, reject) => {
      fail = () => reject(Error('response lost'));
    }));
    fireEvent.click(button('Replace cloud copy'));
    expect(button('Open cloud copy')).toBeDisabled();
    type(1, 'after retry');
    fireEvent.click(button('Download draft'));
    expect(vi.mocked(downloadFile).mock.calls[0]![2]).toContain('after retry');
    await act(async () => { fail(); });
    act(() => previous.openCloudCopy!());
    await tick();
    expect(screen.queryByRole('button', { name: 'Open cloud copy' })).toBeNull();
    expect(button('Retry cloud save')).toBeEnabled();
    expect(texts()[1]).toBe('after retry');
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(true);
    expect(persistUserDocument).toHaveBeenCalledTimes(1);
  });

  it('groups typing, keeps edits through filtered indentation, retries the latest draft and reloads', async () => {
    const app = await mount();
    expect(button('Undo')).toBeDisabled();
    expect(button('Redo')).toBeDisabled();
    expect(button('Undo')).toHaveAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open sub-bullets in page view' })[0]!);
    expect(texts()).toEqual(['first', 'last']);
    type(0, 'ed');
    type(0, 'edited');
    type(1, 'draft');
    fireEvent.keyDown(bullets()[1]!, { key: 'z', metaKey: true });
    expect(texts()).toEqual(['edited', 'last']);
    fireEvent.click(button('Undo'));
    expect(texts()).toEqual(['first', 'last']);
    fireEvent.keyDown(bullets()[0]!, { key: 'y', ctrlKey: true });
    fireEvent.click(button('Redo'));
    expect(texts()).toEqual(['edited', 'draft']);
    fireEvent.keyDown(bullets()[1]!, { key: 'Tab' });
    expect(texts()).toEqual(['edited', 'draft']);
    expect(app.getContext().state.tree[0]!.children[0]!.children[0]!.text).toBe('draft');
    expect(app.getContext().state.tree[0]!.children[1]).toEqual(hidden);
    fireEvent.click(button('Undo'));
    expect(button('Redo')).toBeEnabled();

    const original = Storage.prototype.setItem;
    const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
      original.call(this, key, value);
    });
    type(1, 'new branch');
    await act(async () => {});
    expect(button('Redo')).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('temporary copy');
    fireEvent.click(button('Retry backup'));
    type(1, 'latest');
    await act(async () => {});
    expect(readOfflineDocumentCache('scratch')?.tree[0]!.children[2]!.text).toBe('latest');
    expect(readOfflineDocumentCache('different-owner')).toBeNull();
    quota.mockRestore();
    fireEvent.click(button('Retry backup'));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sessionStorage.length).toBe(0);
    app.unmount(); // navigate away before the debounce expires
    expect(persistUserDocument).not.toHaveBeenCalled();

    const reopened = await mount();
    expect(texts()).toEqual(['edited', 'latest']);
    expect(reopened.getContext().expanded.has('first')).toBe(true);
    expect(reopened.getContext().state.zoomPath).toEqual(['parent']);
    expect(button('Redo')).toBeDisabled();
    await tick();
    expect(persistUserDocument).not.toHaveBeenCalled();
    fireEvent.click(button('Undo'));
    expect(texts()).toEqual(['edited', 'draft']);
    fireEvent.keyDown(bullets()[1]!, { key: 'z', shiftKey: true, ctrlKey: true });
    fireEvent.click(button('Replace cloud copy'));
    await act(async () => {});
    expect(vi.mocked(persistUserDocument).mock.calls[0]![0].tree[0]!.children[2]!.text).toBe('latest');
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(false);
  });

  it('leaves the editor open on cloud failure and serializes retries with more typing', async () => {
    await mount();
    await tick();
    expect(persistUserDocument).not.toHaveBeenCalled();
    vi.mocked(persistUserDocument).mockRejectedValueOnce(new Error('save failed'));
    type(0, 'draft');
    await tick();
    expect(texts()[0]).toBe('draft');
    type(0, 'retry me');
    let finish!: () => void;
    vi.mocked(persistUserDocument).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(button('Retry cloud save'));
    expect(button('Saving…')).toBeDisabled();
    type(0, 'while saving');
    await tick();
    expect(persistUserDocument).toHaveBeenCalledTimes(2);
    await act(async () => { finish(); });
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(true);
    await tick();
    expect(vi.mocked(persistUserDocument).mock.calls.map(([doc]) => doc.tree[0]!.text))
      .toEqual(['draft', 'retry me', 'while saving']);
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(false);
  });

  it('keeps working without either storage area and warns before leaving until a retry succeeds', async () => {
    const app = await mount();
    const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('blocked'); });
    type(0, 'still editing');
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent('export');
    const leaving = new Event('beforeunload', { cancelable: true });
    await act(async () => { window.dispatchEvent(leaving); });
    expect(leaving.defaultPrevented).toBe(true);
    expect(texts()[0]).toBe('still editing');
    denied.mockRestore();
    fireEvent.click(button('Retry backup'));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(readOfflineDocumentCache('scratch')?.tree).toEqual(app.getContext().state.tree);
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  });

  it('keeps a draft across auth refresh and navigation when cloud and both storage areas fail', async () => {
    const first = await mount();
    const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('blocked'); });
    vi.mocked(persistUserDocument).mockRejectedValueOnce(Error('offline'));
    type(1, 'in memory');
    identity.user = { ...identity.user };
    await tick();
    expect(button('Retry cloud save')).toBeEnabled();
    first.unmount();
    await mount();
    expect(texts()[1]).toBe('in memory');
    expect(screen.getByRole('alert')).toHaveTextContent('Keep this tab open');
    denied.mockRestore();
    fireEvent.click(button('Retry backup'));
    await act(async () => {});
    expect(readOfflineDocumentCache('scratch')?.tree[1]!.text).toBe('in memory');
  });

  it('forgets the memory-only draft on sign-out', async () => {
    render(<AuthProvider><div /></AuthProvider>);
    const first = await mount();
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('blocked'); });
    type(0, 'temporary');
    await act(async () => {});
    first.unmount();
    act(() => authChanged('SIGNED_OUT', null));
    blocked.mockRestore();
    await mount();
    expect(texts()[0]).toBe('parent');
  });

  it('opens the fetched copy without uploading anything and leaves the draft undoable', async () => {
    const first = await mount();
    type(1, 'local draft');
    first.unmount();
    await mount();
    fireEvent.click(button('Open cloud copy'));
    await tick();
    expect(texts()[1]).toBe('other');
    expect(persistUserDocument).not.toHaveBeenCalled();
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(false);
    fireEvent.click(button('Undo'));
    expect(texts()[1]).toBe('local draft');
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(true);
  });

  it('checks for unseen changes before uploading edits to a backup opened offline', async () => {
    const first = await mount();
    first.unmount();
    vi.mocked(fetchUserDocument).mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'));
    await mount();
    type(0, 'offline draft');
    await tick();
    expect(persistUserDocument).not.toHaveBeenCalled();
    fireEvent.click(button('Check cloud copy'));
    await act(async () => {});
    expect(texts()[0]).toBe('offline draft');
    vi.mocked(fetchUserDocument).mockResolvedValueOnce({ ...remote, tree: [node('elsewhere')] });
    fireEvent.click(button('Check cloud copy'));
    type(0, 'typed during check');
    await tick();
    expect(persistUserDocument).not.toHaveBeenCalled();
    expect(texts()[0]).toBe('typed during check');
    fireEvent.click(button('Open cloud copy'));
    expect(texts()).toEqual(['elsewhere']);
    fireEvent.click(button('Undo'));
    expect(texts()[0]).toBe('typed during check');
  });

  it('acknowledges a matching cloud copy after reconnecting without uploading again', async () => {
    const first = await mount();
    type(1, 'already saved');
    const tree = first.getContext().state.tree;
    first.unmount();
    vi.mocked(fetchUserDocument).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ ...remote, tree });
    await mount();
    fireEvent.click(button('Check cloud copy'));
    await tick();
    expect(readOfflineDocumentCache('scratch')?.pending).toBe(false);
    expect(screen.getByRole('status', { name: 'Cloud sync' })).toHaveTextContent('Cloud copy up to date');
    expect(persistUserDocument).not.toHaveBeenCalled();
    fireEvent.click(button('Undo'));
    expect(texts()[1]).toBe('other');
  });

  it('ends a typing group on focus change even if the intervening note is untouched', async () => {
    await mount();
    type(0, 'one');
    act(() => bullets()[1]!.focus());
    type(0, 'two');
    fireEvent.click(button('Undo'));
    expect(texts()[0]).toBe('one');
    fireEvent.click(button('Undo'));
    expect(texts()[0]).toBe('parent');
  });

  it('clears editing actions for a hidden row and restores the draft after navigation and merge', async () => {
    const app = await mount();
    type(1, 'changed');
    fireEvent.keyDown(bullets()[1]!, { key: 'Enter', ctrlKey: true });
    expect(texts()).toEqual(['parent']);
    expect(app.getContext().editingBulletId).toBeNull();
    fireEvent.click(button('Undo'));
    act(() => app.getContext().dispatch({ type: 'NAVIGATE_TO_BULLET', id: 'last' }));
    type(1, 'second');
    act(() => app.getContext().dispatch({ type: 'MERGE_WITH_PREVIOUS', id: 'last', targetId: 'first' }));
    expect(texts()).toEqual(['firstsecond']);
    fireEvent.click(button('Undo'));
    expect(texts()).toEqual(['first', 'second']);
    fireEvent.click(button('Undo'));
    fireEvent.click(button('Undo'));
    expect(texts()).toEqual(['parent', 'changed']);
    fireEvent.click(button('Redo'));
    fireEvent.click(button('Redo'));
    expect(texts()).toEqual(['first', 'second']);
  });

  it('preserves an unsaved edit when the version picker replaces the tree', async () => {
    const app = await mount();
    type(1, 'pending');
    act(() => app.getContext().dispatch({
      type: 'HYDRATE', payload: { tree: [node('version')], zoomPath: [], settings: remote.settings },
    }));
    expect(texts()).toEqual(['version']);
    fireEvent.click(button('Undo'));
    expect(texts()).toEqual(['parent', 'pending']);
  });

  it('retains a legacy import until a save actually succeeds', async () => {
    localStorage.setItem('bullet-notes:v1', JSON.stringify({
      tree: [node('import')], settings: remote.settings, zoomPath: [],
    }));
    vi.mocked(fetchUserDocument).mockResolvedValueOnce(null);
    vi.mocked(persistUserDocument).mockRejectedValueOnce(Error('offline'));
    await mount();
    await tick();
    expect(texts()).toEqual(['import']);
    expect(localStorage.getItem('bullet-notes:v1')).not.toBeNull();
    fireEvent.click(button('Retry cloud save'));
    await act(async () => {});
    expect(localStorage.getItem('bullet-notes:v1')).toBeNull();
  });

  it('restores legacy undo history only with a matching authenticated document', async () => {
    localStorage.setItem('bullet-notes:v1:offline-cache', JSON.stringify({
      tree: remote.tree, zoomPath: [], settings: remote.settings,
    }));
    localStorage.setItem('bullet-notes:v1:history', JSON.stringify({
      past: [{ tree: [node('prior')], zoomPath: [] }], future: [],
    }));
    const first = await mount();
    expect(button('Undo')).toBeEnabled();
    first.unmount();
    vi.mocked(fetchUserDocument).mockResolvedValueOnce({ ...remote, tree: [node('changed')] });
    await mount();
    expect(texts()).toEqual(['changed']);
    expect(button('Undo')).toBeDisabled();
    expect(button('Redo')).toBeDisabled();
  });

  it('loads the temporary tab copy offline and never offers local history on a shared note', async () => {
    const first = await mount();
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage) throw Error('full');
      original.call(this, key, value);
    });
    type(0, 'recover this');
    first.unmount();
    vi.mocked(fetchUserDocument).mockRejectedValueOnce(new Error('offline'));
    const offline = await mount();
    expect(texts()[0]).toBe('recover this');
    expect(screen.getByRole('alert')).toHaveTextContent('temporary copy');
    offline.unmount();
    renderWithProvider(<Editor />, { mode: 'shared', shareToken: 'fake', seed: {
      tree: [node('shared')], zoomPath: [], settings: remote.settings,
    } });
    expect(texts()).toEqual(['shared']);
    expect(screen.queryByRole('button', { name: 'Download draft' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Edit history' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(readOfflineDocumentCache('scratch')?.tree[0]!.text).toBe('recover this');
  });
});
