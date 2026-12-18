import fs from 'node:fs';
import path from 'node:path';
import type { BookProgress, PageMode, PersistedState } from '../shared/types';

const PAGE_MODES: PageMode[] = ['auto', 'flow', 1, 2, 3];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clampZoom(zoom: unknown): number {
  const value = typeof zoom === 'number' && Number.isFinite(zoom) ? zoom : 1;
  return Math.round(Math.min(1.4, Math.max(0.8, value)) * 100) / 100;
}

export function normalizePageMode(mode: unknown): PageMode {
  if (mode === 'auto') return 'auto';
  if (mode === 'flow') return 'flow';
  if (mode === 1 || mode === 2 || mode === 3) return mode;
  if (mode === '1' || mode === '2' || mode === '3') return Number(mode) as 1 | 2 | 3;
  return 'auto';
}

export function createDefaultState(): PersistedState {
  return {
    version: 1,
    libraryRoot: null,
    lastBookId: null,
    pageMode: 'auto',
    zoom: 1,
    books: {},
  };
}

function sanitizeBookProgress(raw: unknown): BookProgress {
  const input = isRecord(raw) ? raw : {};
  const read: Record<string, true> = {};
  if (isRecord(input.read)) {
    for (const key of Object.keys(input.read)) {
      if (input.read[key] === true) read[key] = true;
    }
  }
  return {
    read,
    lastChapterId: typeof input.lastChapterId === 'string' ? input.lastChapterId : null,
    lastOpenedAt: typeof input.lastOpenedAt === 'number' ? input.lastOpenedAt : null,
  };
}

export function sanitizeState(raw: unknown): PersistedState {
  const state = createDefaultState();
  if (!isRecord(raw)) return state;

  state.libraryRoot = typeof raw.libraryRoot === 'string' && raw.libraryRoot ? raw.libraryRoot : null;
  state.lastBookId = typeof raw.lastBookId === 'string' && raw.lastBookId ? raw.lastBookId : null;
  state.pageMode = normalizePageMode(raw.pageMode);
  state.zoom = clampZoom(raw.zoom);
  if (isRecord(raw.books)) {
    for (const [bookId, progress] of Object.entries(raw.books)) {
      if (!bookId || bookId.includes('/') || bookId.includes('\\')) continue;
      state.books[bookId] = sanitizeBookProgress(progress);
    }
  }
  return state;
}

export class StateStore {
  readonly filePath: string;
  private state: PersistedState;

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, 'state.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return sanitizeState(JSON.parse(raw));
    } catch {
      return createDefaultState();
    }
  }

  get(): PersistedState {
    return this.state;
  }

  /** 修改状态并原子写回 state.json；写入失败会抛错 */
  update(mutator: (state: PersistedState) => void): PersistedState {
    mutator(this.state);
    this.save();
    return this.state;
  }

  private save(): void {
    const tempFile = `${this.filePath}.${process.pid}.tmp`;
    const payload = JSON.stringify(this.state, null, 2);
    fs.writeFileSync(tempFile, payload, 'utf8');
    fs.renameSync(tempFile, this.filePath);
  }
}

export function ensureBookProgress(state: PersistedState, bookId: string): BookProgress {
  let progress = state.books[bookId];
  if (!progress) {
    progress = { read: {}, lastChapterId: null, lastOpenedAt: null };
    state.books[bookId] = progress;
  }
  return progress;
}

export { PAGE_MODES };
