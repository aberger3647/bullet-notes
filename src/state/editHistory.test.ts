import { describe, expect, it } from 'vitest';
import { node } from '../test/factories';
import { appReducer, historyWithText, initialAppState } from './reducer';
import { getChildrenForZoom, getVisibleOrder } from './treeOps';
import { MAX_HISTORY, type AppAction, type AppState, type BulletNode } from './types';

// Independent model: rows in sibling order, parent pointers, one zoom target.
// Cloning the whole small table avoids sharing any mutation logic with treeOps.
type Row = { id: string; parent: string | null; text: string; completed: boolean };
type View = { rows: Row[]; zoom: string | null };
const row = (id: string, parent: string | null, text = ''): Row => ({ id, parent, text, completed: false });

function ancestors(view: View, id: string | null) {
  const path = [];
  while (id !== null) {
    path.unshift(id);
    id = view.rows.find(r => r.id === id)!.parent;
  }
  return path;
}

function outline(rows: Row[], parent: string | null): BulletNode[] {
  return rows.filter(r => r.parent === parent).map(r =>
    node(r.id, outline(rows, r.id), { text: r.text, completed: r.completed }));
}

function exercise(seed: number) {
  let random = seed;
  const pick = (size: number) => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    return Math.floor(random / 2 ** 32 * size);
  };
  let view: View = {
    rows: [row('a', null), row('b', 'a'), row('c', 'b'), row('d', 'a'), row('e', null)],
    zoom: null,
  };
  let state: AppState = { ...initialAppState, tree: outline(view.rows, null) };
  const past: View[] = [];
  const future: View[] = [];
  let typing: string | null = null;
  let hide = false;
  for (let step = 0; step < 96; step++) {
    const next = structuredClone(view);
    const { rows } = next;
    const active = rows[pick(rows.length)]!;
    const id = active.id;
    const fresh = 'n' + step;
    const siblings = (parent: string | null) => rows.filter(r => r.parent === parent);
    const own = siblings(active.parent);
    const index = own.indexOf(active);
    let action: AppAction;
    switch (pick(13)) {
      case 0: {
        action = { type: 'NEW_SIBLING_AFTER', afterId: id, newId: fresh };
        rows.splice(rows.indexOf(active) + 1, 0, row(fresh, active.parent));
        break;
      }
      case 1: {
        action = { type: 'APPEND_CHILD', parentId: id, newId: fresh };
        rows.push(row(fresh, id));
        break;
      }
      case 2:
      case 3: {
        const parent = rows[pick(rows.length + 1)]?.id ?? null;
        const at = pick(siblings(parent).length + 3) - 1;
        action = { type: 'MOVE_NODE', activeId: id, newParentId: parent, index: at };
        if (ancestors(view, parent).includes(id)) break;
        rows.splice(rows.indexOf(active), 1);
        const before = siblings(parent)[Math.max(0, at)];
        active.parent = parent;
        rows.splice(before ? rows.indexOf(before) : rows.length, 0, active);
        break;
      }
      case 4: {
        action = { type: 'INDENT', id };
        const parent = own.slice(0, index).filter(r => !hide || !r.completed).at(-1);
        if (parent) {
          active.parent = parent.id;
          rows.splice(rows.indexOf(active), 1);
          rows.push(active);
        }
        break;
      }
      case 5: {
        action = { type: 'OUTDENT', id };
        const parent = rows.find(r => r.id === active.parent);
        if (parent) {
          active.parent = parent.parent;
          rows.splice(rows.indexOf(active), 1);
          rows.splice(rows.indexOf(parent) + 1, 0, active);
        }
        break;
      }
      case 6:
        action = { type: 'TOGGLE_COMPLETE', id };
        active.completed = !active.completed;
        break;
      case 7:
        action = { type: 'ZOOM_INTO', id, newChildId: fresh };
        if (!siblings(id).length) rows.push(row(fresh, id));
        next.zoom = id;
        break;
      case 8:
        hide = !hide;
        action = { type: 'SET_HIDE_COMPLETED', value: hide };
        break;
      case 9:
      case 10:
        action = { type: 'UNDO' };
        break;
      case 11:
        action = { type: 'REDO' };
        break;
      default:
        action = { type: 'SET_TEXT', id, text: fresh };
        active.text = fresh;
    }
    const trace = JSON.stringify({ seed, step, action });
    if (action.type === 'UNDO' || action.type === 'REDO') {
      const undo = action.type === 'UNDO';
      const target = (undo ? past : future).pop();
      if (target) {
        (undo ? future : past).push(view);
        view = target;
        typing = null;
      }
    } else if (view.zoom !== next.zoom ||
      JSON.stringify(outline(view.rows, null)) !== JSON.stringify(outline(rows, null))) {
      if (action.type !== 'SET_TEXT' || typing !== id) past.push(view);
      if (past.length > MAX_HISTORY) past.shift();
      typing = action.type === 'SET_TEXT' ? id : null;
      future.length = 0;
      view = next;
    }
    state = appReducer(state, action);
    const seen = new Set<string>();
    function visit(nodes: BulletNode[]) {
      for (const n of nodes) {
        if (seen.has(n.id)) throw Error('Cycle or duplicate ' + trace);
        seen.add(n.id);
        visit(n.children);
      }
    }
    visit(state.tree);
    expect(seen.size, trace).toBe(view.rows.length);
    expect(state.tree, trace).toEqual(outline(view.rows, null));
    expect(state.zoomPath, trace).toEqual(ancestors(view, view.zoom));
    const history = historyWithText(state);
    expect([history.past.length, history.future.length], trace).toEqual([past.length, future.length]);
    const expanded = new Set(view.rows.filter((_, i) => i % 3 !== 2).map(r => r.id));
    const visible = (parent: string | null): string[] => view.rows
      .filter(r => r.parent === parent && !(hide && r.completed))
      .flatMap(r => [r.id, ...(expanded.has(r.id) ? visible(r.id) : [])]);
    const children = getChildrenForZoom(state.tree, state.zoomPath);
    expect(getVisibleOrder(children, expanded, state.settings.hideCompleted), trace).toEqual(visible(view.zoom));
  }
}

describe('nested edit histories', () => {
  it.each([1, 9, 28, 121, 802, 2026])('matches an independent ordered parent table, seed %i', exercise);

  it('keeps redo for invalid or clamped no-ops, including a replayed insert', () => {
    const start = { ...initialAppState, tree: [node('p', [node('a')])] };
    const undone = appReducer(appReducer(start, { type: 'TOGGLE_COMPLETE', id: 'p' }), { type: 'UNDO' });
    for (const parent of ['a', 'p', 'missing']) {
      for (const index of [-1, 0, 42, NaN]) {
        expect(appReducer(undone, { type: 'MOVE_NODE', activeId: 'a', newParentId: parent, index })).toBe(undone);
      }
    }
    expect(appReducer(undone, { type: 'APPEND_CHILD', parentId: 'a', newId: 'p' })).toBe(undone);
    expect(appReducer(undone, { type: 'REDO' }).tree[0]!.completed).toBe(true);
  });

  it('retains every untouched object across a deep edit, snapshot and undo', () => {
    const forest = (prefix: string, [width, ...rest]: number[]): BulletNode[] =>
      Array.from({ length: width ?? 0 }, (_, i) => node(prefix + i, forest(prefix + i + '.', rest)));
    const flatten = (nodes: BulletNode[]): BulletNode[] => nodes.flatMap(n => [n, ...flatten(n.children)]);
    const tree = forest('', [32, 8, 8]);
    const originals = new Set(flatten(tree));
    const next = appReducer({ ...initialAppState, tree }, { type: 'TOGGLE_COMPLETE', id: '15.3.4' });
    expect(flatten(next.tree).filter(n => originals.has(n))).toHaveLength(2333);
    expect(next.history.past[0]!.tree).toBe(tree);
    expect(appReducer(next, { type: 'UNDO' }).tree).toBe(tree);
    expect(flatten(tree).some(n => n.completed)).toBe(false);
  });
});
