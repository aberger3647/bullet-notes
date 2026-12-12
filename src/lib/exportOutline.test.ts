import { describe, it, expect } from 'vitest';
import { node } from '../test/factories';
import { exportRecoveryOutline, exportToMarkdown, exportToPlainText, exportToJSON } from './exportOutline';
import { parseImportedOutline } from './importOutline';

describe('exportRecoveryOutline', () => {
  it('keeps only outline content at every depth and imports with fresh identities', () => {
    const text = '  Café 🌿\r\n\t[x] second line  ';
    const nested = { ...node('key', [], { text, shareToken: 'hidden-token' }), session: 'secret' };
    const completed = node('hidden', [nested], { text: '', completed: true, shareToken: 'hidden' });
    const tree = [
      { ...node('private-id', [completed], { text: 'Parent', shareToken: 'private' }), owner: 'other' },
      node('outside', [], { text: 'Sibling' }),
    ];
    const output = exportRecoveryOutline(tree);
    expect(output).toBe(JSON.stringify([
      { text: 'Parent', completed: false, children: [
        { text: '', completed: true, children: [{ text, completed: false, children: [] }] },
      ] },
      { text: 'Sibling', completed: false, children: [] },
    ], null, 2));
    let id = 0;
    expect(parseImportedOutline(output, () => String(++id))).toEqual([
      node('1', [node('2', [node('3', [], { text })], { text: '', completed: true })], { text: 'Parent' }),
      node('4', [], { text: 'Sibling' }),
    ]);
  });
});

describe('exportToMarkdown', () => {
  it('renders a nested GFM task list', () => {
    const tree = [
      node('a', [node('b', [], { text: 'child', completed: true })], { text: 'root' }),
      node('c', [], { text: 'second root' }),
    ];
    expect(exportToMarkdown(tree)).toBe(
      '- [ ] root\n  - [x] child\n- [ ] second root',
    );
  });

  it('flattens embedded newlines to spaces', () => {
    expect(exportToMarkdown([node('a', [], { text: 'line1\nline2' })])).toBe('- [ ] line1 line2');
  });
});

describe('exportToPlainText', () => {
  it('renders a tab-indented outline with no checkboxes', () => {
    const tree = [node('a', [node('b', [], { text: 'child' })], { text: 'root' })];
    expect(exportToPlainText(tree)).toBe('root\n\tchild');
  });
});

describe('exportToJSON', () => {
  it('round-trips the tree with full fidelity', () => {
    const tree = [node('a', [node('b')], { text: 'root', completed: true })];
    const json = exportToJSON(tree);
    expect(JSON.parse(json)).toEqual(tree);
  });
});
