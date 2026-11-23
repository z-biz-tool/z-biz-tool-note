import type { Note } from '../types';

export function sameNote(note: Note | null | undefined, snapshot: Note): note is Note {
  return !!note && note.id === snapshot.id && note.filePath === snapshot.filePath;
}

/** Only acknowledge the bytes actually written; never replace the live buffer. */
export function applySavedSnapshot(note: Note, snapshot: Note, filePath: string): Note {
  if (!sameNote(note, snapshot)) return note;
  return {
    ...note,
    filePath,
    title: filePath !== snapshot.filePath && note.title === snapshot.title
      ? filePath.split('/').pop()?.replace(/\.(md|markdown)$/i, '') || note.title
      : note.title,
    isDirty: note.content !== snapshot.content || note.title !== snapshot.title,
  };
}

interface SaveDependencies {
  writeFile: (path: string, content: string) => Promise<unknown>;
  getNote: (identity: Note) => Note | null | undefined;
  commit: (snapshot: Note, path: string) => void;
  wal: {
    write: (path: string, content: string) => void;
    clearIfContent: (path: string, content: string) => void;
  };
}

/** All panes (including background flush and Save As) share this per-path queue. */
export function createNoteSaver({ writeFile, getNote, commit, wal }: SaveDependencies) {
  const queues = new Map<string, Promise<unknown>>();
  const pending = new Set<{ note: Note; path: string }>();

  const stage = (note: Note) => {
    if (note.filePath) wal.write(note.filePath, note.content);
    // An untitled note also needs WAL protection while Save As is in flight.
    for (const request of pending) {
      if (sameNote(note, request.note)) wal.write(request.path, note.content);
    }
  };

  const save = (identity: Note, path = identity.filePath): Promise<Note | null> => {
    if (!path) return Promise.resolve(null);
    const request = { note: identity, path };
    pending.add(request);
    const initial = getNote(identity);
    if (sameNote(initial, identity)) stage(initial);

    const run = async () => {
      // Queued saves must use the live buffer and respect closed or renamed notes.
      const live = getNote(identity);
      if (!sameNote(live, identity)) return null;
      const snapshot = { ...live };
      await writeFile(path, snapshot.content);
      commit(snapshot, path);
      const current = getNote({ ...snapshot, filePath: path });
      if (current && sameNote(current, { ...snapshot, filePath: path }) && current.isDirty) {
        stage(current);
      } else {
        wal.clearIfContent(path, snapshot.content);
      }
      if (snapshot.filePath && snapshot.filePath !== path && current) {
        // The live buffer has moved to the new path, not disappeared.
        wal.clearIfContent(snapshot.filePath, current.content);
        wal.clearIfContent(snapshot.filePath, snapshot.content);
      }
      return snapshot;
    };
    const result = (queues.get(path) ?? Promise.resolve()).then(run, run);
    // Failed writes preserve WAL and cannot poison the queue or reject cleanup.
    const settled = result.then(() => {}, () => {}).finally(() => {
      pending.delete(request);
      if (queues.get(path) === settled) queues.delete(path);
    });
    queues.set(path, settled);
    return result;
  };

  return { save, stage };
}
