import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSourceMatches, sourceMatchIndex, replaceSourceMatches } from '../src/lib/sourceSearch.ts';

const options = { caseSensitive: false, wholeWord: false };
const cursor = { from: 0, to: 0 };

test('source replacement preserves newly appended paragraphs and exact Markdown bytes', () => {
  const hiddenRichDoc = '# Original\n\nold target';
  const source = hiddenRichDoc + '\n\n新增段落 target\n\n[[双链]]  **原样**\n';
  const selected = findSourceMatches(source, 'target', options)[1];
  const one = replaceSourceMatches(source, 'target', '替换', options, selected);
  assert.equal(one.text, '# Original\n\nold target\n\n新增段落 替换\n\n[[双链]]  **原样**\n');
  const all = replaceSourceMatches(source, 'target', '替换', options, cursor, true);
  assert.equal(all.text, '# Original\n\nold 替换\n\n新增段落 替换\n\n[[双链]]  **原样**\n');
  assert.equal(hiddenRichDoc, '# Original\n\nold target');
});

test('switching source tabs searches the new buffer, never applies matches from the previous doc', () => {
  const tabs = ['# A\n\nvery long prefix target\n\nA新增', '# B\n\ntarget\n\nB新增段落 target'];
  const staleSelection = findSourceMatches(tabs[0], 'target', options)[0];
  const result = replaceSourceMatches(tabs[1], 'target', 'B替换', options, staleSelection, true);
  assert.equal(result.text, '# B\n\nB替换\n\nB新增段落 B替换');
  assert.equal(tabs[0], '# A\n\nvery long prefix target\n\nA新增');
  // Switching back (or reopening search after a mode change) derives fresh offsets.
  const back = replaceSourceMatches(tabs[0], 'target', 'A替换', options, cursor);
  assert.equal(back.text, '# A\n\nvery long prefix A替换\n\nA新增');
});

test('case sensitivity is honored for matching and replacement', () => {
  const text = 'Cat cat CAT scatter';
  assert.equal(findSourceMatches(text, 'cat', options).length, 4);
  assert.equal(findSourceMatches(text, 'cat', { ...options, caseSensitive: true }).length, 2);
  assert.equal(replaceSourceMatches(text, 'cat', 'X', { caseSensitive: true, wholeWord: true }, cursor, true).text,
    'Cat X CAT scatter');
});

test('whole words recognize repeated adjacent words, Chinese and Unicode boundaries', () => {
  const whole = { ...options, wholeWord: true };
  assert.equal(findSourceMatches('cat cat scatter cat-cat cat_cat', 'cat', whole).length, 2);
  const text = '粗体 粗体，粗体。加粗体 粗体字\n粗体';
  assert.equal(findSourceMatches(text, '粗体', whole).length, 4);
  assert.equal(replaceSourceMatches(text, '粗体', '替换', whole, cursor, true).text,
    '替换 替换，替换。加粗体 粗体字\n替换');
  assert.equal(findSourceMatches('café caféine café', 'café', whole).length, 2);
});

test('special characters in both query and replacement stay literal', () => {
  for (const query of ['.*', '[x]', '$1', '\\', '(a)+?', '^${}|']) {
    const text = `before ${query}\n\n${query} after`;
    assert.equal(findSourceMatches(text, query, options).length, 2);
    assert.equal(replaceSourceMatches(text, query, '$& $1 \\ replacement', options, cursor, true).text,
      'before $& $1 \\ replacement\n\n$& $1 \\ replacement after');
  }
});

test('next/previous wrap and use the current textarea selection or cursor', () => {
  const matches = findSourceMatches('one xx one xx one', 'one', options);
  assert.equal(sourceMatchIndex(matches, cursor), 0);
  assert.equal(sourceMatchIndex(matches, matches[0], 1), 1);
  assert.equal(sourceMatchIndex(matches, matches[2], 1), 0);
  assert.equal(sourceMatchIndex(matches, matches[0], -1), 2);
  assert.equal(sourceMatchIndex(matches, { from: 5, to: 5 }, 1), 1);
  assert.equal(sourceMatchIndex(matches, { from: 5, to: 5 }, -1), 0);
  assert.equal(sourceMatchIndex([], cursor, 1), -1);
});

test('single replace advances selection with length changes; repeated replacements do not lose text', () => {
  const first = replaceSourceMatches('中文 target target\n尾段', 'target', '替换更长的字', options, cursor);
  assert.equal(first.text, '中文 替换更长的字 target\n尾段');
  assert.equal(first.text.slice(first.selection.from, first.selection.to), 'target');
  const second = replaceSourceMatches(first.text, 'target', '$&', options, first.selection);
  assert.equal(second.text, '中文 替换更长的字 $&\n尾段');
  assert.equal(second.selection.from, second.selection.to);
});

test('multiline source and surrogate pairs keep textarea-compatible offsets', () => {
  const text = '😀中文\n\n中文😀';
  const matches = findSourceMatches(text, '中文', options);
  assert.deepEqual(matches, [{ from: 2, to: 4 }, { from: 6, to: 8 }]);
  assert.equal(replaceSourceMatches(text, '中文\n\n中文', '段落', options, cursor).text, '😀段落😀');
  assert.equal(replaceSourceMatches(text, '', 'no', options, cursor, true).text, text);
  assert.equal(replaceSourceMatches(text, 'missing', 'no', options, cursor, true).text, text);
});
