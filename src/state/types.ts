export type BulletNode = {
  id: string;
  text: string;
  completed: boolean;
  children: BulletNode[];
  shareToken?: string;
};

export type Settings = {
  hideCompleted: boolean;
  theme: 'light' | 'dark';
};

export type Snapshot = {
  tree: BulletNode[];
  zoomPath: string[];
};

export type HistoryState = {
  past: Snapshot[];
  future: Snapshot[];
};

export type FocusCaret = 'all' | 'end' | { offset: number };

export type AppState = {
  tree: BulletNode[];
  zoomPath: string[];
  settings: Settings;
  history: HistoryState;
  textEdit?: { id: string; before: Snapshot };
  focusedId: string | null;
  focusCaret: FocusCaret;
};

export type PersistedState = {
  tree: BulletNode[];
  zoomPath: string[];
  settings: Settings;
};

export type AppAction =
  | { type: 'HYDRATE'; payload: PersistedState; keepUndo?: boolean }
  | { type: 'END_TEXT_EDIT' }
  | { type: 'NEW_SIBLING_AFTER'; afterId: string; newId?: string }
  | { type: 'NEW_SIBLING_BEFORE'; beforeId: string; newId?: string }
  | { type: 'APPEND_CHILD'; parentId: string; newId?: string }
  | { type: 'INDENT'; id: string; hideCompleted?: boolean }
  | { type: 'OUTDENT'; id: string }
  | { type: 'TOGGLE_COMPLETE'; id: string }
  | { type: 'BULK_INDENT'; ids: string[] }
  | { type: 'BULK_OUTDENT'; ids: string[] }
  | { type: 'BULK_TOGGLE_COMPLETE'; ids: string[] }
  | { type: 'SET_TEXT'; id: string; text: string }
  | { type: 'DELETE_NODE'; id: string }
  | { type: 'MERGE_WITH_PREVIOUS'; id: string; targetId: string }
  | { type: 'DUPLICATE_NODE'; id: string; newId?: string }
  | { type: 'PASTE_SUBTREE'; afterId: string; subtree: BulletNode; newId?: string }
  | { type: 'PASTE_OUTLINE'; afterId: string; roots: BulletNode[]; newId?: string }
  | { type: 'IMPORT_OUTLINE'; parentId: string; roots: BulletNode[] }
  | { type: 'SET_NODE_SHARE'; id: string; shareToken: string }
  | { type: 'CLEAR_NODE_SHARES'; id: string }
  | { type: 'SET_FOCUSED'; id: string | null; caret?: FocusCaret }
  | { type: 'ZOOM_INTO'; id: string; newChildId?: string }
  | { type: 'ZOOM_BACK' }
  | { type: 'ZOOM_TO_LEVEL'; level: number }
  | { type: 'NAVIGATE_TO_BULLET'; id: string }
  | { type: 'SET_HIDE_COMPLETED'; value: boolean }
  | { type: 'SET_THEME'; value: Settings['theme'] }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'RESTORE_HISTORY'; history: HistoryState }
  | {
      type: 'MOVE_NODE';
      activeId: string;
      /** null = top level */
      newParentId: string | null;
      /** index among newParentId's children (or the root list) after the move */
      index: number;
    };

export const MAX_HISTORY = 50;
