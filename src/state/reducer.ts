import type { AppAction, AppState, BulletNode, FocusCaret, HistoryState, Snapshot } from './types';
import { MAX_HISTORY } from './types';
import {
  createNode,
  appendChild,
  findNodeById,
  indentNode,
  insertSiblingAfter,
  insertSiblingsAfter,
  insertSiblingBefore,
  locateNode,
  replaceNodeInPlace,
  duplicateSubtree,
  mergeNodeIntoPrevious,
  moveNodeToPosition,
  outdentNode,
  removeNode,
  sanitizeZoomPath,
  getChildrenForZoom,
  getZoomPathToNode,
  setNodeText,
  setNodeShareToken,
  clearShareTokensInSubtree,
  reapplyLiveShareTokens,
  toggleComplete,
  setNodesCompleted,
  indentNodes,
  outdentNodes,
} from './treeOps';

const initialSettings = { hideCompleted: false, theme: 'light' as const };

export const initialAppState: AppState = {
  tree: [createNode({ text: '' })],
  zoomPath: [],
  settings: initialSettings,
  history: { past: [], future: [] },
  focusedId: null,
  focusCaret: 'all',
};

function capPast(past: Snapshot[]): Snapshot[] {
  if (past.length <= MAX_HISTORY) return past;
  return past.slice(past.length - MAX_HISTORY);
}

function snapshotOf(state: AppState): Snapshot {
  // Tree operations copy changed paths. A snapshot can retain the immutable roots.
  return { tree: state.tree, zoomPath: state.zoomPath };
}

/** Include the current typing group for persistence, Undo and the next commit. */
export function historyWithText({ history, textEdit }: Pick<AppState, 'history' | 'textEdit'>): HistoryState {
  if (!textEdit) return history;
  return { past: capPast([...history.past, textEdit.before]), future: [] };
}

function withCommit(state: AppState, next: Partial<AppState>): AppState {
  let zoomPath = next.zoomPath ?? state.zoomPath;
  if (next.tree && !next.zoomPath && zoomPath.length) {
    const valid = sanitizeZoomPath(next.tree, zoomPath);
    if (valid.length !== zoomPath.length) {
      // Moving the zoomed branch changes its ancestors, not its identity.
      const id = zoomPath.at(-1)!;
      zoomPath = findNodeById(next.tree, id) ? [...getZoomPathToNode(next.tree, id), id] : valid;
    }
  }
  return {
    ...state,
    ...next,
    zoomPath,
    textEdit: undefined,
    history: {
      past: capPast([...historyWithText(state).past, snapshotOf(state)]),
      future: [],
    },
  };
}

/**
 * True for a freshly-created, still-blank bullet (e.g. via Enter, or Enter+Tab to
 * indent) that a paste should take over rather than leave behind as a stray empty
 * row. Excludes shared nodes so a paste can never silently orphan a live share link.
 */
function isEmptyPasteTarget(node: BulletNode): boolean {
  return node.text === '' && node.children.length === 0 && !node.shareToken;
}

function stepHistory(state: AppState, undo: boolean): AppState {
  const { past, future } = historyWithText(state);
  const target = undo ? past.at(-1) : future[0];
  if (!target) return state;
  const current = snapshotOf(state);
  const tree = reapplyLiveShareTokens(target.tree, state.tree);
  return {
    ...state,
    tree,
    zoomPath: sanitizeZoomPath(tree, target.zoomPath),
    focusedId: null,
    textEdit: undefined,
    history: undo
      ? { past: past.slice(0, -1), future: [current, ...future] }
      : { past: capPast([...past, current]), future: future.slice(1) },
  };
}

export function appReducer(state: AppState, action: AppAction): AppState {
  // A replayed insert must never create two rows with the same identity.
  const newId = 'newId' in action ? action.newId : undefined;
  if (newId && findNodeById(state.tree, newId)) return state;
  switch (action.type) {
    case 'HYDRATE': {
      const tree = action.payload.tree?.length ? action.payload.tree : initialAppState.tree;
      const zoomPath = sanitizeZoomPath(tree, action.payload.zoomPath ?? []);
      const settings = { ...initialSettings, ...action.payload.settings };
      const loaded = { tree, zoomPath, settings, focusedId: null };
      if (action.keepUndo) return withCommit(state, loaded);
      return { ...state, ...loaded, history: { past: [], future: [] }, textEdit: undefined };
    }
    case 'SET_FOCUSED':
      return { ...state, focusedId: action.id, focusCaret: action.caret ?? 'all' };
    case 'SET_HIDE_COMPLETED':
      return { ...state, settings: { ...state.settings, hideCompleted: action.value } };
    case 'SET_THEME':
      return { ...state, settings: { ...state.settings, theme: action.value } };
    case 'UNDO':
    case 'REDO':
      return stepHistory(state, action.type === 'UNDO');
    case 'RESTORE_HISTORY':
      return { ...state, textEdit: undefined, history: action.history };
    case 'END_TEXT_EDIT':
      return state.textEdit ? { ...state, history: historyWithText(state), textEdit: undefined } : state;
    case 'SET_TEXT': {
      const nextTree = setNodeText(state.tree, action.id, action.text);
      if (nextTree === state.tree) return state;
      if (state.textEdit?.id === action.id) {
        const reverted = findNodeById(state.textEdit.before.tree, action.id)?.text === action.text;
        return { ...state, tree: nextTree, textEdit: reverted ? undefined : state.textEdit };
      }
      // Redo restores a whole tree and would overwrite this edit.
      const history = state.history.future.length > 0
        ? { past: state.history.past, future: [] }
        : historyWithText(state);
      return { ...state, tree: nextTree, history, textEdit: { id: action.id, before: snapshotOf(state) } };
    }
    case 'DELETE_NODE': {
      const loc = locateNode(state.tree, action.id);
      if (!loc) return state;
      // Keep at least one bullet in the document.
      if (!loc.parent && loc.siblings.length === 1) return state;
      const focusTarget =
        loc.index > 0
          ? loc.siblings[loc.index - 1]!.id
          : loc.parent?.id ?? loc.siblings[loc.index + 1]?.id ?? null;
      const focusCaret: FocusCaret = loc.index > 0 || loc.parent ? 'end' : { offset: 0 };
      const nextTree = removeNode(state.tree, action.id);
      if (nextTree === state.tree) return state;
      const zoomPath = sanitizeZoomPath(nextTree, state.zoomPath);
      return withCommit(state, { tree: nextTree, zoomPath, focusedId: focusTarget, focusCaret });
    }
    case 'MERGE_WITH_PREVIOUS': {
      if (action.id === action.targetId) return state;
      const targetLoc = locateNode(state.tree, action.targetId);
      if (!targetLoc) return state;
      if (!locateNode(state.tree, action.id)) return state;
      const caretOffset = targetLoc.node.text.length;
      const nextTree = mergeNodeIntoPrevious(state.tree, action.id, action.targetId);
      if (nextTree === state.tree) return state;
      return withCommit(state, {
        tree: nextTree,
        focusedId: action.targetId,
        focusCaret: { offset: caretOffset },
      });
    }
    case 'DUPLICATE_NODE': {
      const loc = locateNode(state.tree, action.id);
      if (!loc) return state;
      let usedFirstId = false;
      const dup = duplicateSubtree(loc.node, () => {
        if (!usedFirstId) {
          usedFirstId = true;
          return action.newId ?? crypto.randomUUID();
        }
        return crypto.randomUUID();
      });
      const nextTree = insertSiblingAfter(state.tree, action.id, dup);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: dup.id, focusCaret: 'end' });
    }
    case 'PASTE_SUBTREE': {
      const loc = locateNode(state.tree, action.afterId);
      if (!loc) return state;
      let usedFirstId = false;
      const fresh = duplicateSubtree(action.subtree, () => {
        if (!usedFirstId) {
          usedFirstId = true;
          return action.newId ?? crypto.randomUUID();
        }
        return crypto.randomUUID();
      });
      const nextTree = isEmptyPasteTarget(loc.node)
        ? replaceNodeInPlace(state.tree, action.afterId, [fresh])
        : insertSiblingAfter(state.tree, action.afterId, fresh);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: fresh.id, focusCaret: 'end' });
    }
    case 'PASTE_OUTLINE': {
      if (action.roots.length === 0) return state;
      const loc = locateNode(state.tree, action.afterId);
      if (!loc) return state;
      let usedFirstId = false;
      const fresh = action.roots.map((r) =>
        duplicateSubtree(r, () => {
          if (!usedFirstId) {
            usedFirstId = true;
            return action.newId ?? crypto.randomUUID();
          }
          return crypto.randomUUID();
        }),
      );
      const nextTree = isEmptyPasteTarget(loc.node)
        ? replaceNodeInPlace(state.tree, action.afterId, fresh)
        : insertSiblingsAfter(state.tree, action.afterId, fresh);
      if (nextTree === state.tree) return state;
      return withCommit(state, {
        tree: nextTree,
        focusedId: fresh[fresh.length - 1]!.id,
        focusCaret: 'end',
      });
    }
    case 'IMPORT_OUTLINE': {
      if (action.roots.length === 0) return state;
      const fresh = action.roots.map((r) => duplicateSubtree(r, () => crypto.randomUUID()));
      const nextTree =
        action.parentId === '__root__'
          ? [...state.tree, ...fresh]
          : fresh.reduce((tree, root) => appendChild(tree, action.parentId, root), state.tree);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    case 'SET_NODE_SHARE': {
      const nextTree = setNodeShareToken(state.tree, action.id, action.shareToken);
      if (nextTree === state.tree) return state;
      return { ...state, tree: nextTree };
    }
    case 'CLEAR_NODE_SHARES': {
      const nextTree = clearShareTokensInSubtree(state.tree, action.id);
      if (nextTree === state.tree) return state;
      return { ...state, tree: nextTree };
    }
    case 'TOGGLE_COMPLETE': {
      const nextTree = toggleComplete(state.tree, action.id);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    case 'BULK_TOGGLE_COMPLETE': {
      if (action.ids.length === 0) return state;
      const anyIncomplete = action.ids.some((id) => findNodeById(state.tree, id)?.completed === false);
      const nextTree = setNodesCompleted(state.tree, action.ids, anyIncomplete);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    case 'BULK_INDENT': {
      if (action.ids.length === 0) return state;
      const nextTree = indentNodes(state.tree, action.ids, state.settings.hideCompleted);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    case 'BULK_OUTDENT': {
      if (action.ids.length === 0) return state;
      const nextTree = outdentNodes(state.tree, action.ids);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    case 'NEW_SIBLING_AFTER': {
      const fresh = action.newId
        ? createNode({ id: action.newId, text: '' })
        : createNode({ text: '' });
      const nextTree = insertSiblingAfter(state.tree, action.afterId, fresh);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: fresh.id, focusCaret: 'all' });
    }
    case 'NEW_SIBLING_BEFORE': {
      const fresh = action.newId
        ? createNode({ id: action.newId, text: '' })
        : createNode({ text: '' });
      const nextTree = insertSiblingBefore(state.tree, action.beforeId, fresh);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: fresh.id, focusCaret: 'all' });
    }
    case 'APPEND_CHILD': {
      const fresh = action.newId
        ? createNode({ id: action.newId, text: '' })
        : createNode({ text: '' });
      const nextTree =
        action.parentId === '__root__'
          ? [...state.tree, fresh]
          : appendChild(state.tree, action.parentId, fresh);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: fresh.id, focusCaret: 'all' });
    }
    case 'INDENT': {
      const nextTree = indentNode(state.tree, action.id, action.hideCompleted ?? state.settings.hideCompleted);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree, focusedId: action.id, focusCaret: 'all' });
    }
    case 'OUTDENT': {
      const nextTree = outdentNode(state.tree, action.id);
      if (nextTree === state.tree) return state;
      // Keep the user's current view in place — outdenting never re-zooms. If the
      // outdented node lands outside the zoomed subtree, it just leaves view.
      const stillVisible = getChildrenForZoom(nextTree, state.zoomPath).some((n) => n.id === action.id);
      return withCommit(state, {
        tree: nextTree,
        focusedId: stillVisible ? action.id : null,
        focusCaret: 'all',
      });
    }
    case 'ZOOM_INTO': {
      const loc = locateNode(state.tree, action.id);
      if (!loc) return state;
      const nextPath = [...getZoomPathToNode(state.tree, action.id), action.id];
      if (loc.node.children.length === 0) {
        if (action.newChildId && findNodeById(state.tree, action.newChildId)) return state;
        const first = action.newChildId
          ? createNode({ id: action.newChildId, text: '' })
          : createNode({ text: '' });
        const nextTree = appendChild(state.tree, action.id, first);
        return withCommit(state, { tree: nextTree, zoomPath: nextPath, focusedId: first.id, focusCaret: 'all' });
      }
      if (state.zoomPath.at(-1) === action.id) return state;
      return withCommit(state, { zoomPath: nextPath, focusedId: null });
    }
    case 'ZOOM_BACK': {
      if (state.zoomPath.length === 0) return state;
      const nextPath = state.zoomPath.slice(0, -1);
      return withCommit(state, { zoomPath: nextPath, focusedId: null });
    }
    case 'ZOOM_TO_LEVEL': {
      const level = Math.max(0, Math.floor(action.level));
      const clamped = Math.min(level, state.zoomPath.length);
      const nextPath = state.zoomPath.slice(0, clamped);
      const same =
        nextPath.length === state.zoomPath.length &&
        nextPath.every((id, i) => id === state.zoomPath[i]);
      if (same) return state;
      return withCommit(state, { zoomPath: nextPath, focusedId: null });
    }
    case 'NAVIGATE_TO_BULLET': {
      if (!findNodeById(state.tree, action.id)) return state;
      const zoomPath = getZoomPathToNode(state.tree, action.id);
      if (zoomPath.at(-1) === state.zoomPath.at(-1)) {
        return { ...state, focusedId: action.id, focusCaret: 'all' };
      }
      return withCommit(state, { zoomPath, focusedId: action.id, focusCaret: 'all' });
    }
    case 'MOVE_NODE': {
      const { activeId, newParentId, index } = action;
      const nextTree = moveNodeToPosition(state.tree, activeId, newParentId, index);
      if (nextTree === state.tree) return state;
      return withCommit(state, { tree: nextTree });
    }
    default:
      return state;
  }
}
