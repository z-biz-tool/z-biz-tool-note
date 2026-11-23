import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installHooks } from './helpers/hooks.ts';
import type { Note } from '../src/types/index.ts';
import { applySavedSnapshot, createNoteSaver, sameNote } from '../src/lib/noteSave.ts';

installHooks();
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
} });
const { walStore } = await import('../src/hooks/useAutoSave.ts');
beforeEach(() => storage.clear());

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const note = (id: string, content = 'original', path = `/${id}.md`): Note => ({
  id, filePath: path, content, title: id, isDirty: true,
});

function harness(initial: Note[], writeFile: (path: string, content: string) => Promise<void>) {
  let tabs = initial;
  let split: Note | null = null;
  let active = initial[0].id;
  const saver = createNoteSaver({
    wal: walStore,
    writeFile,
    getNote: identity => tabs.find(t => sameNote(t, identity)) ?? (sameNote(split, identity) ? split : null),
    commit: (snapshot, path) => {
      tabs = tabs.map(t => applySavedSnapshot(t, snapshot, path));
      if (split) split = applySavedSnapshot(split, snapshot, path);
    },
  });
  return {
    saver,
    get tabs() { return tabs; },
    get current() { return tabs.find(t => t.id === active)!; },
    get split() { return split; },
    activate(id: string) { active = id; },
    openSplit(id: string) { split = tabs.find(t => t.id === id)!; },
    edit(id: string, content: string) {
      tabs = tabs.map(t => t.id === id ? { ...t, content, isDirty: true } : t);
      if (split?.id === id) split = { ...split, content, isDirty: true };
      saver.stage(tabs.find(t => t.id === id)!);
    },
    move(id: string, filePath: string) { tabs = tabs.map(t => t.id === id ? { ...t, filePath } : t); },
    close(id: string) { tabs = tabs.filter(t => t.id !== id); },
  };
}

test('slow main save + new input + tab switch preserves dirty buffer and real WAL', async () => {
  const gate = deferred();
  let disk = '';
  const h = harness([note('a'), note('b', 'B')], async (_path, content) => {
    await gate.promise;
    disk = content;
  });
  const saving = h.saver.save(h.current);
  await Promise.resolve(); // start the writer before typing
  h.edit('a', 'original\n\nnew paragraph');
  h.activate('b');
  gate.resolve();
  await saving;
  assert.equal(disk, 'original');
  assert.equal(h.current.content, 'B');
  assert.equal(h.current.isDirty, true);
  assert.equal(h.tabs[0].content, 'original\n\nnew paragraph');
  assert.equal(h.tabs[0].isDirty, true);
  assert.equal(walStore.readAll()['/a.md'].content, h.tabs[0].content);
});

test('completion cleans only the unchanged snapshot, not whichever tab/pane is active', async () => {
  const gate = deferred();
  const h = harness([note('a'), note('b')], () => gate.promise);
  h.openSplit('a');
  const saving = h.saver.save(h.split!);
  await Promise.resolve();
  h.activate('b');
  h.openSplit('b');
  gate.resolve();
  await saving;
  assert.equal(h.tabs[0].isDirty, false);
  assert.equal(h.current.isDirty, true);
  assert.equal(h.split!.isDirty, true);
  assert.equal(walStore.readAll()['/a.md'], undefined);
});

test('main/split/background writes share one queue and dequeue the latest buffer', async () => {
  const first = deferred();
  const writes: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let disk = '';
  const h = harness([note('a')], async (_path, content) => {
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    writes.push(content);
    if (writes.length === 1) await first.promise;
    disk = content;
    inFlight--;
  });
  h.openSplit('a');
  const main = h.saver.save(h.current);
  await Promise.resolve();
  h.edit('a', 'second');
  const split = h.saver.save(h.split!);
  h.edit('a', 'latest');
  const background = h.saver.save(h.tabs[0]);
  assert.deepEqual(writes, ['original']);
  assert.equal(walStore.readAll()['/a.md'].content, 'latest');
  first.resolve();
  await Promise.all([main, split, background]);
  assert.equal(maxInFlight, 1);
  assert.deepEqual(writes, ['original', 'latest', 'latest']);
  assert.equal(disk, 'latest');
  assert.equal(h.current.isDirty, false);
  assert.equal(h.split!.isDirty, false);
  assert.equal(walStore.readAll()['/a.md'], undefined);
});

test('failed slow save never writes old WAL back and the queue still accepts a retry', async () => {
  const first = deferred();
  let calls = 0;
  let disk = '';
  const h = harness([note('a')], async (_path, content) => {
    if (++calls === 1) await first.promise;
    disk = content;
  });
  const saving = h.saver.save(h.current);
  await Promise.resolve();
  h.edit('a', 'newest after failure');
  first.reject(new Error('disk full'));
  await assert.rejects(saving, /disk full/);
  assert.equal(h.current.isDirty, true);
  assert.equal(walStore.readAll()['/a.md'].content, 'newest after failure');
  await h.saver.save(h.current);
  assert.equal(disk, 'newest after failure');
  assert.equal(h.current.isDirty, false);
});

test('Save As tracks original ID through dialog/tab switch and stages in-flight untitled edits', async () => {
  const gate = deferred();
  let disk = '';
  const h = harness([note('a', 'draft', ''), note('b')], async (_path, content) => {
    await gate.promise;
    disk = content;
  });
  const dialogIdentity = h.current;
  h.edit('a', 'edited during dialog');
  h.activate('b');
  const saving = h.saver.save(dialogIdentity, '/saved.md');
  await Promise.resolve();
  h.edit('a', 'edited during write');
  assert.equal(walStore.readAll()['/saved.md'].content, 'edited during write');
  gate.resolve();
  await saving;
  assert.equal(disk, 'edited during dialog');
  assert.equal(h.tabs[0].id, 'a');
  assert.equal(h.tabs[0].filePath, '/saved.md');
  assert.equal(h.tabs[0].content, 'edited during write');
  assert.equal(h.tabs[0].isDirty, true);
  assert.equal(h.current.filePath, '/b.md');
  assert.equal(h.current.isDirty, true);
  assert.equal(walStore.readAll()['/saved.md'].content, 'edited during write');
  await h.saver.save(h.tabs[0]);
  assert.equal(disk, 'edited during write');
  assert.equal(walStore.readAll()['/saved.md'], undefined);
});

test('failed Save As keeps original path, dirty state and latest destination WAL', async () => {
  const gate = deferred();
  const h = harness([note('a', 'draft', '')], () => gate.promise);
  const saving = h.saver.save(h.current, '/new.md');
  await Promise.resolve();
  h.edit('a', 'unsaved new paragraph');
  gate.reject(new Error('permission denied'));
  await assert.rejects(saving, /permission denied/);
  assert.equal(h.current.filePath, '');
  assert.equal(h.current.isDirty, true);
  assert.equal(walStore.readAll()['/new.md'].content, 'unsaved new paragraph');
});

test('renamed/closed identities cannot be acknowledged or revived by old writes', async () => {
  const gate = deferred();
  const writes: string[] = [];
  const h = harness([note('a')], async (path) => { writes.push(path); await gate.promise; });
  const original = h.current;
  const saving = h.saver.save(original);
  await Promise.resolve();
  const queued = h.saver.save(original);
  h.move('a', '/moved.md');
  h.edit('a', 'new at moved path');
  gate.resolve();
  await Promise.all([saving, queued]);
  assert.deepEqual(writes, ['/a.md']);
  assert.equal(h.current.filePath, '/moved.md');
  assert.equal(h.current.isDirty, true);
  assert.equal(walStore.readAll()['/moved.md'].content, 'new at moved path');
  h.close('a');
  assert.equal(await h.saver.save(original), null);
});

test('WAL conditional clearing compares content, not timestamp, and preserves newer entries', () => {
  walStore.write('/a.md', 'old');
  walStore.write('/a.md', 'new');
  walStore.clearIfContent('/a.md', 'old');
  assert.equal(walStore.readAll()['/a.md'].content, 'new');
  walStore.clearIfContent('/a.md', 'new');
  assert.equal(walStore.readAll()['/a.md'], undefined);
});

test('Save As completion retains title edits and does not touch another path with the same ID', () => {
  const snapshot = note('a');
  const changed = { ...snapshot, title: 'new title' };
  const saved = applySavedSnapshot(changed, snapshot, '/copy.md');
  assert.equal(saved.title, 'new title');
  assert.equal(saved.isDirty, true);
  const moved = { ...changed, filePath: '/other.md' };
  assert.equal(applySavedSnapshot(moved, snapshot, '/copy.md'), moved);
});
