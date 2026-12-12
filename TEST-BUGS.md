# Test suite findings — triage list

The test suite was written TDD-style: each test encodes *expected/correct* behavior, not
just whatever the code currently does. This file is the backlog of anything worth your
attention that surfaced while writing it.

The original 192 tests covered the nested zoom regression. Section 2 records
additional editor and recovery cases found in the shallow checkout.

---

## 1. Regression guarded — zoom into a nested bullet

- **Was:** zooming into an indented bullet built a broken `zoomPath`, so the body rendered
  the parent's children while the heading/breadcrumb showed the right bullet. Fixed earlier
  in `src/state/reducer.ts` (`ZOOM_INTO` now uses `getZoomPathToNode`).
- **Now guarded by:** `src/state/reducer.test.ts` →
  *"REGRESSION: zooming into a deeply nested node builds the full path and shows ITS children"*
  and *"builds the full path even when already zoomed elsewhere"*.
- **Action:** none. Keep the tests.

## 2. Editing and filtering

### 2a. Grouped text undo and local recovery

The shallow checkout contains only `866cc54bf8b882ca5cf343f10f416ab411eb3ec2`.
The earlier nested zoom regression above and the carried stale-redo test motivated
these additional checks.

| Minimal trace | Before | Expected now |
| --- | --- | --- |
| Zoom into a parent, type in a child, Undo | Leaves the page | Reverts only that typing group |
| Complete, Undo, edit, Redo | Old snapshot replaces the edit at the base commit | Edit survives |
| Hide completed, indent B in A / completed / B | B disappears under the hidden parent | B becomes a child of A |
| Zoom into P, move P under Q | Trail still reads P | Trail reads Q / P |
| Replay an insert with an existing ID | Duplicate row identity | No change |
| Edit, fail the history write, reload | New text can meet stale redo | Load only matching history |
| Open a synced backup offline, type, wait for debounce | One upload despite the failed read | Zero uploads until explicit review |
| Keep the recovery callbacks, edit, call the older ones | Old text can overwrite the backup, replace the draft or get uploaded | Retry backs up the latest draft and stale cloud actions do nothing |
| Check draft A, edit to B, receive cloud A | Check clears the warning and schedules an upload of B | B remains pending for review |

For an immutable tree with unique IDs and distinct child arrays, detaching a branch
removes every possible cyclic destination from lookup. Reinsertion preserves the
detached subtree as one object. A missing destination returns the original tree.
This argument assumes well-formed inputs and fresh generated IDs.

`editHistory.test.ts` compares six seeded 96-action histories with an independent
parent table after every step. It checks reachability, uniqueness, sibling order,
text, completion, zoom, visible order and history depth. This is sampled evidence.
`dragProjection.test.ts` enumerates all six nontrivial single-row reorders of three
visible siblings in one filtered, zoomed fixture. `offlineDocumentCache.test.ts`
checks all 16 subsets of denied document and history writes across both storage
areas. `localEditing.test.tsx` exercises mocked saves, retries, remount and auth
refresh. If both backup locations fail, a memory-only draft lasts until sign-out
or a hard reload. Download draft lets the user save a local outline while both
storage areas and sync are unavailable. The test intercepts the download request.
The browser or operating system can still block saving the file.

For structural sharing, the base and patch each toggled leaf `15.3.4` 16 times on
the same 32-root tree with eight children per root and eight leaves per child.
Node 26.14.0 ran three warm-up pairs and seven measured pairs with alternating
order. Comparing the serialized tree, history and zoom gave zero mismatches or
errors. Of 2,336 original node objects, the median retained in the resulting tree
rose from 7 (range 7–7) to 2,333 (2,333–2,333). The first snapshot retained 0
(0–0) and 2,336 (2,336–2,336), respectively. Timing varied with machine load.
Lookup and browser storage still traverse the document. These counts establish
sharing only, with no end-to-end speed estimate.

Undo and redo now share a single history step. The header and Settings use the
same controls. Indent and outdent replace one sibling list each. The exported
descendant and visibility helpers still have direct tests, so they remain intact.

### 2b. Hiding completed bullets also hides their open children
- With "Hide completed" on, a completed **parent** disappears and takes its whole subtree
  with it — including any *incomplete* children. This matches how the real UI filters
  per-level (`AppStateProvider.getVisibleForView` + `BulletList.filterVisible`), and the pure
  helper `filterCompletedVisible` does the same.
- Encoded in `treeOps.test.ts` → *"hides an incomplete child when its parent is completed"*.
- **Decide:** intended (a done branch is done) or a surprise (you lose sight of open
  sub-tasks under a checked-off parent)?

## 3. Housekeeping notes (no action required)

- **Lint is now clean and blocking.** The 22 errors + 2 warnings this file used to describe
  (`react-hooks/refs` / `react-hooks/set-state-in-effect` in `src/sync/*` and `src/context/*`)
  were fixed — moved "always-fresh ref" assignments into a bare `useEffect`, and replaced
  `setState` at the top of data-fetching effects with the "adjust state during render"
  pattern. `npm run lint` is enforced (no `continue-on-error`) in CI.
- **Sync coverage** uses mocks in `src/test/setup.ts` by default.
  `localEditing.test.tsx` runs the real primary document hook and reducer with
  synthetic storage and mocked fetch and save functions.
  **End-to-end coverage now exists** (`npm run e2e`, Playwright, `e2e/`) for local editing and
  shared/collab document loading (including view-only enforcement) with all Supabase traffic
  mocked at the network layer — see `AGENTS.md` for how to test real two-client realtime
  collaboration against the live instance, which isn't wired into CI.
