import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  AddLibraryResult,
  BootstrapPayload,
  ChapterContent,
  ChapterVersionContent,
  ChapterVersionsResult,
  FinalizeResult,
  LibrarySnapshot,
  PersistedState,
  RemoveBookResult,
  RemoveLibraryRootResult,
  RestoreBookResult,
  RestoreVersionResult,
  SaveChapterResult,
  SetBookTitleResult,
  UiPrefs,
} from '../shared/types';
import { decodeTextBuffer, encodingLabel } from './encoding';
import {
  TITLE_FILE_NAME,
  mergeRootScans,
  normalizeBookTitle,
  scanLibraryRoot,
  type LibraryRootScan,
} from './library';
import { finalizeChapterFile, findBackups, restoreBackupFile, saveChapterFile } from './saver';
import { StateStore, clampZoom, ensureBookProgress, normalizePageMode } from './state';
import { LibraryWatcher } from './watcher';

export interface AppServiceOptions {
  userDataDir: string;
  documentsDir: string;
  /** 开发/工作区布局下的候选书库（项目同级 novels 目录） */
  workspaceLibraryCandidate?: string;
  envLibraryRoot?: string;
  appVersion: string;
}

function assertSafeId(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 512 ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new Error(`无效的${label}`);
  }
}

export class AppService {
  private readonly stateStore: StateStore;
  private readonly watcher: LibraryWatcher;
  private library: LibrarySnapshot | null = null;
  private refreshQueue: Promise<void> = Promise.resolve();
  private emitLibrary: ((snapshot: LibrarySnapshot) => void) | null = null;
  private readonly appVersion: string;

  constructor(options: AppServiceOptions) {
    this.appVersion = options.appVersion;
    this.stateStore = new StateStore(options.userDataDir);
    this.ensureInitialRoots(options);
    this.watcher = new LibraryWatcher(() => {
      void this.refreshLibrary(true);
    });
  }

  /** 首次启动时确定初始书库目录；迁移旧版 state.json 的单个 libraryRoot */
  private ensureInitialRoots(options: AppServiceOptions): void {
    const state = this.stateStore.get();
    if (state.librariesInitialized) return;

    const seeds: string[] = [];
    const envRoot = options.envLibraryRoot?.trim();
    if (envRoot) {
      seeds.push(path.resolve(envRoot));
    } else if (
      options.workspaceLibraryCandidate &&
      fs.existsSync(options.workspaceLibraryCandidate)
    ) {
      seeds.push(path.resolve(options.workspaceLibraryCandidate));
    } else {
      const dir = path.join(options.documentsDir, '校阅书库');
      fs.mkdirSync(dir, { recursive: true });
      seeds.push(path.resolve(dir));
    }
    this.stateStore.update((draft) => {
      draft.libraryRoots = seeds;
      draft.librariesInitialized = true;
    });
  }

  onLibraryUpdated(listener: (snapshot: LibrarySnapshot) => void): void {
    this.emitLibrary = listener;
  }

  async init(): Promise<void> {
    const { snapshot } = await this.scanAll();
    this.library = snapshot;
    this.migrateLegacyProgress(snapshot);
    this.watcher.start(this.stateStore.get().libraryRoots);
  }

  close(): void {
    this.watcher.stop();
  }

  getCurrentLibrary(): LibrarySnapshot {
    if (!this.library) {
      throw new Error('书库尚未初始化');
    }
    return this.library;
  }

  getBootstrap(): BootstrapPayload {
    const library = this.getCurrentLibrary();
    return {
      library,
      state: this.stateStore.get(),
      appVersion: this.appVersion,
      watching: library.watching,
    };
  }

  private rootsSignature(roots: string[]): string {
    return roots.map((root) => path.resolve(root)).join('\u0000');
  }

  /** 扫描全部书库目录并按绝对路径合并（排除已从书库移除的作品） */
  private async scanAll(): Promise<{ snapshot: LibrarySnapshot; signature: string }> {
    const roots = this.stateStore.get().libraryRoots.map((root) => path.resolve(root));
    const signature = this.rootsSignature(roots);
    const scans: LibraryRootScan[] = await Promise.all(
      roots.map((root) => scanLibraryRoot(root)),
    );
    this.stampBookAddedAt(scans);
    const removed = this.stateStore.get().removedBooks;
    const snapshot = mergeRootScans(scans, removed, roots.length > 0);
    return { snapshot, signature };
  }

  /**
   * 确定各作品“加入书架的时间”：首次扫描到的作品记下当前时间并写入 state.bookAddedAt，
   * 以后不再改变（改书名、编辑章节、移除后重新加入、移除目录后重新添加都保持原来的顺序）。
   * 同一次扫描里一起出现的作品时间相同，排序时再按目录创建时间分先后。
   */
  private stampBookAddedAt(scans: LibraryRootScan[]): void {
    const known = { ...this.stateStore.get().bookAddedAt };
    let changed = false;
    const stamp = Date.now();
    for (const scan of scans) {
      for (const book of scan.books) {
        const key = path.resolve(book.path);
        let addedAt = known[key];
        if (!(typeof addedAt === 'number' && Number.isFinite(addedAt) && addedAt > 0)) {
          addedAt = stamp;
          known[key] = addedAt;
          changed = true;
        }
        book.addedAt = addedAt;
      }
    }
    if (changed) {
      this.stateStore.update((draft) => {
        draft.bookAddedAt = known;
      });
    }
  }

  /**
   * 旧版 state.json 的阅读进度键是书目录名；新版书籍 id 为 “目录名@路径哈希”。
   * 首次扫描后按目录名把旧进度迁移到新 id，避免老用户丢失已读与位置。
   */
  private migrateLegacyProgress(snapshot: LibrarySnapshot): void {
    const state = this.stateStore.get();
    const moves: Array<{ from: string; to: string }> = [];
    for (const book of snapshot.books) {
      if (book.id === book.dirName) continue;
      if (!Object.prototype.hasOwnProperty.call(state.books, book.dirName)) continue;
      if (Object.prototype.hasOwnProperty.call(state.books, book.id)) continue;
      moves.push({ from: book.dirName, to: book.id });
    }
    let nextLastBookId = state.lastBookId;
    if (nextLastBookId && !snapshot.books.some((book) => book.id === nextLastBookId)) {
      const legacyMatch = snapshot.books.find((book) => book.dirName === nextLastBookId);
      if (legacyMatch) nextLastBookId = legacyMatch.id;
    }
    const lastChanged = nextLastBookId !== state.lastBookId;
    if (moves.length === 0 && !lastChanged) return;
    this.stateStore.update((draft) => {
      for (const { from, to } of moves) {
        if (draft.books[from] && !draft.books[to]) {
          draft.books[to] = draft.books[from];
          delete draft.books[from];
        }
      }
      if (lastChanged) draft.lastBookId = nextLastBookId;
    });
  }

  /** 串行重扫全部书库并广播，避免文件监听与手动刷新互相覆盖 */
  refreshLibrary(broadcast = true): Promise<LibrarySnapshot> {
    const run = async (): Promise<void> => {
      const { snapshot, signature } = await this.scanAll();
      if (signature !== this.rootsSignature(this.stateStore.get().libraryRoots)) {
        return; // 扫描期间书库列表已变，由后续刷新接管
      }
      this.library = snapshot;
      if (broadcast) this.emitLibrary?.(snapshot);
    };
    this.refreshQueue = this.refreshQueue.then(run, run);
    return this.refreshQueue.then(() => this.getCurrentLibrary());
  }

  /** 追加一个或多个书库目录（已存在的跳过）；不清空已有书架，也不改变现有书籍的已读进度 */
  async addLibraryRoots(rawRoots: unknown): Promise<AddLibraryResult> {
    try {
      if (!Array.isArray(rawRoots)) throw new Error('书库目录无效');
      const state = this.stateStore.get();
      const existing = new Set(state.libraryRoots.map((root) => path.resolve(root)));
      const added: string[] = [];
      const skipped: string[] = [];
      for (const raw of rawRoots) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const resolved = path.resolve(raw.trim());
        if (existing.has(resolved)) {
          skipped.push(resolved);
          continue;
        }
        existing.add(resolved);
        added.push(resolved);
      }
      if (added.length > 0) {
        this.stateStore.update((draft) => {
          draft.libraryRoots = [
            ...draft.libraryRoots.map((root) => path.resolve(root)),
            ...added,
          ];
          draft.librariesInitialized = true;
        });
        this.watcher.start(this.stateStore.get().libraryRoots);
      }
      const library = added.length > 0 ? await this.refreshLibrary(true) : this.getCurrentLibrary();
      return {
        canceled: false,
        added,
        skipped,
        library,
        state: this.stateStore.get(),
        watching: library.watching,
      };
    } catch (error) {
      return {
        canceled: false,
        added: [],
        skipped: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 从书库列表移除一个目录（不删除磁盘文件；该目录下的作品从书架隐藏） */
  async removeLibraryRoot(rawRoot: unknown): Promise<RemoveLibraryRootResult> {
    try {
      if (typeof rawRoot !== 'string' || !rawRoot.trim()) throw new Error('书库目录无效');
      const resolved = path.resolve(rawRoot.trim());
      const state = this.stateStore.get();
      if (!state.libraryRoots.some((root) => path.resolve(root) === resolved)) {
        throw new Error('该书库目录不在列表中');
      }
      this.stateStore.update((draft) => {
        draft.libraryRoots = draft.libraryRoots.filter(
          (root) => path.resolve(root) !== resolved,
        );
        draft.removedBooks = draft.removedBooks.filter(
          (item) => path.resolve(item.root) !== resolved,
        );
      });
      this.watcher.start(this.stateStore.get().libraryRoots);
      const library = await this.refreshLibrary(true);
      const latest = this.stateStore.get();
      if (latest.lastBookId && !library.books.some((book) => book.id === latest.lastBookId)) {
        this.stateStore.update((draft) => {
          draft.lastBookId = null;
        });
      }
      return {
        ok: true,
        removed: resolved,
        library,
        state: this.stateStore.get(),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 从书库移除作品：只写入移除记录并从书架隐藏，不改动磁盘上的任何文件 */
  async removeBook(rawBookId: unknown): Promise<RemoveBookResult> {
    try {
      assertSafeId(rawBookId, '书籍标识');
      const book = this.getCurrentLibrary().books.find((item) => item.id === rawBookId);
      if (!book) throw new Error('这本书已不在书库中');
      const bookPath = path.resolve(book.path);
      this.stateStore.update((draft) => {
        if (!draft.removedBooks.some((item) => path.resolve(item.path) === bookPath)) {
          draft.removedBooks.push({
            path: bookPath,
            title: book.title,
            root: path.resolve(book.root),
            removedAt: Date.now(),
          });
        }
        if (draft.lastBookId === book.id) draft.lastBookId = null;
      });
      const library = await this.refreshLibrary(true);
      return {
        ok: true,
        title: book.title,
        path: bookPath,
        library,
        state: this.stateStore.get(),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 把已移除的作品重新加入书库（只删除移除记录并重扫，不动文件） */
  async restoreBook(rawPath: unknown): Promise<RestoreBookResult> {
    try {
      if (typeof rawPath !== 'string' || !rawPath.trim()) throw new Error('作品路径无效');
      const resolved = path.resolve(rawPath.trim());
      const entry = this.stateStore
        .get()
        .removedBooks.find((item) => path.resolve(item.path) === resolved);
      if (!entry) {
        return {
          ok: false,
          error: '没有找到对应的移除记录',
          library: this.getCurrentLibrary(),
          state: this.stateStore.get(),
        };
      }
      this.stateStore.update((draft) => {
        draft.removedBooks = draft.removedBooks.filter(
          (item) => path.resolve(item.path) !== resolved,
        );
      });
      const library = await this.refreshLibrary(true);
      const restored = library.books.some((book) => path.resolve(book.path) === resolved);
      return {
        ok: true,
        restored,
        title: entry.title,
        path: resolved,
        library,
        state: this.stateStore.get(),
        ...(restored
          ? {}
          : { error: '作品文件夹不存在或已不在书库目录中，已清除移除记录' }),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  rescan(): Promise<LibrarySnapshot> {
    return this.refreshLibrary(true);
  }

  async getChapter(bookId: unknown, chapterId: unknown): Promise<ChapterContent> {
    assertSafeId(bookId, '书籍标识');
    assertSafeId(chapterId, '章节标识');

    const library = this.getCurrentLibrary();
    const book = library.books.find((item) => item.id === bookId);
    if (!book) throw new Error('这本书已不在当前书库中');
    const chapter = book.chapters.find((item) => item.id === chapterId);
    if (!chapter) throw new Error('章节不存在，可能已被移动或删除');

    const targetPath = path.join(book.path, chapter.fileName);
    try {
      const buffer = await fsp.readFile(targetPath);
      const decoded = decodeTextBuffer(buffer);
      const stat = await fsp.stat(targetPath);
      return {
        bookId,
        chapterId,
        content: decoded.text,
        encoding: encodingLabel(decoded.encoding),
        eol: decoded.eol,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error('章节文件不存在，可能已被移动或删除');
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`读取章节失败：${message}`);
    }
  }

  /**
   * 保存正文：备份旧版本为 <章名>-vN.bak，再按原编码写回原文件。
   * 若磁盘文件在本次编辑期间被外部改动且未 force，则返回冲突信息而不写入。
   */
  async saveChapter(
    bookId: unknown,
    chapterId: unknown,
    content: unknown,
    baseMtimeMs: unknown,
    force: unknown,
  ): Promise<SaveChapterResult> {
    try {
      assertSafeId(bookId, '书籍标识');
      assertSafeId(chapterId, '章节标识');
      if (typeof content !== 'string') throw new Error('正文内容无效');

      const library = this.getCurrentLibrary();
      const book = library.books.find((item) => item.id === bookId);
      if (!book) throw new Error('这本书已不在当前书库中');
      const chapter = book.chapters.find((item) => item.id === chapterId);
      if (!chapter) throw new Error('章节不存在，可能已被移动或删除');
      if (
        chapter.fileName.includes('/') ||
        chapter.fileName.includes('\\') ||
        chapter.fileName.includes('\0')
      ) {
        throw new Error('章节文件名无效');
      }

      const targetPath = path.join(book.path, chapter.fileName);
      const result = await saveChapterFile(targetPath, content, {
        baseMtimeMs:
          typeof baseMtimeMs === 'number' && Number.isFinite(baseMtimeMs) ? baseMtimeMs : null,
        force: force === true,
      });
      if (!result.ok) {
        return { ok: false, conflict: result.conflict };
      }

      // 重扫并广播最新字数/定稿状态；渲染进程保存期间会跳过自动重载检查
      await this.refreshLibrary(true);
      return {
        ok: true,
        chapter: {
          bookId,
          chapterId,
          content: result.content,
          encoding: result.encoding,
          eol: result.eol,
          mtimeMs: result.mtimeMs,
          size: result.size,
        },
        backup: result.backup,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 定稿：把当前章节文件的原始字节复制到 书目录/定稿/<章名>。
   * 已存在同名副本且内容不同则替换为当前正文（再次点击“定稿”）；正文本身不受影响，可继续修改。
   */
  async finalizeChapter(bookId: unknown, chapterId: unknown): Promise<FinalizeResult> {
    try {
      const { dir, fileName } = this.locateChapter(bookId, chapterId);
      const result = await finalizeChapterFile(dir, fileName);
      if (!result.ok) return { ok: false, error: result.error };
      if (result.action !== 'unchanged') {
        // 重扫广播：章节栏“定”印 / 定稿后改动标记 / 书架定稿计数随之更新
        await this.refreshLibrary(true);
      }
      return { ok: true, action: result.action, fileName: result.relativePath };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 修改书名：不改目录名，只在书目录里写 title.txt（UTF-8，一行书名）。
   * 传空字符串或与目录名相同的书名时删除 title.txt，恢复显示目录名。
   */
  async setBookTitle(bookId: unknown, title: unknown): Promise<SetBookTitleResult> {
    try {
      assertSafeId(bookId, '书籍标识');
      if (typeof title !== 'string') throw new Error('书名无效');
      const library = this.getCurrentLibrary();
      const book = library.books.find((item) => item.id === bookId);
      if (!book) throw new Error('这本书已不在当前书库中');

      const normalized = normalizeBookTitle(title);
      const useCustom = normalized.length > 0 && normalized !== book.dirName;
      const target = path.join(book.path, TITLE_FILE_NAME);

      if (useCustom) {
        if (book.customTitle && book.title === normalized) {
          return { ok: true, title: book.title, customTitle: true, unchanged: true, library };
        }
        // 临时文件以点开头并 .tmp 结尾：监听器会忽略，不会触发半成品扫描
        const tmp = path.join(book.path, `.title.${process.pid}.${Date.now()}.tmp`);
        try {
          await fsp.writeFile(tmp, `${normalized}\n`, 'utf8');
          await fsp.rename(tmp, target);
        } catch (error) {
          await fsp.rm(tmp, { force: true }).catch(() => undefined);
          throw error;
        }
      } else {
        if (!book.customTitle) {
          return { ok: true, title: book.dirName, customTitle: false, unchanged: true, library };
        }
        await fsp.rm(target, { force: true });
      }

      const snapshot = await this.refreshLibrary(true);
      const updated = snapshot.books.find((item) => item.id === bookId);
      return {
        ok: true,
        title: updated?.title ?? (useCustom ? normalized : book.dirName),
        customTitle: updated?.customTitle ?? useCustom,
        library: snapshot,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 校验参数并定位章节文件（书目录 + 文件名） */
  private locateChapter(
    bookId: unknown,
    chapterId: unknown,
  ): { dir: string; fileName: string; targetPath: string } {
    assertSafeId(bookId, '书籍标识');
    assertSafeId(chapterId, '章节标识');
    const library = this.getCurrentLibrary();
    const book = library.books.find((item) => item.id === bookId);
    if (!book) throw new Error('这本书已不在当前书库中');
    const chapter = book.chapters.find((item) => item.id === chapterId);
    if (!chapter) throw new Error('章节不存在，可能已被移动或删除');
    if (
      chapter.fileName.includes('/') ||
      chapter.fileName.includes('\\') ||
      chapter.fileName.includes('\0')
    ) {
      throw new Error('章节文件名无效');
    }
    return {
      dir: book.path,
      fileName: chapter.fileName,
      targetPath: path.join(book.path, chapter.fileName),
    };
  }

  /** 列出某章的全部历史备份（-vN.bak，版本号从大到小）与当前磁盘文件信息 */
  async listVersions(bookId: unknown, chapterId: unknown): Promise<ChapterVersionsResult> {
    const { dir, fileName, targetPath } = this.locateChapter(bookId, chapterId);
    let stat: Awaited<ReturnType<typeof fsp.stat>>;
    try {
      stat = await fsp.stat(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error('章节文件不存在，可能已被移动或删除');
      }
      throw error;
    }
    const backups = await findBackups(dir, fileName);
    return {
      current: { mtimeMs: stat.mtimeMs, size: stat.size },
      versions: backups.map((item) => ({
        version: item.version,
        fileName: item.fileName,
        mtimeMs: item.mtimeMs,
        size: item.size,
      })),
    };
  }

  /** 读取某个历史备份的正文（按原编码解码，只读，不改动任何文件） */
  async getVersion(
    bookId: unknown,
    chapterId: unknown,
    version: unknown,
  ): Promise<ChapterVersionContent> {
    if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) {
      throw new Error('版本号无效');
    }
    const { dir, fileName } = this.locateChapter(bookId, chapterId);
    const backups = await findBackups(dir, fileName);
    const chosen = backups.find((item) => item.version === version);
    if (!chosen) throw new Error(`找不到版本 v${version} 的备份文件（可能已被删除）`);
    const raw = await fsp.readFile(chosen.path);
    const decoded = decodeTextBuffer(raw);
    return {
      version,
      content: decoded.text,
      encoding: encodingLabel(decoded.encoding),
      mtimeMs: chosen.mtimeMs,
      size: chosen.size,
    };
  }

  /**
   * 恢复到某个历史版本：
   * 先把磁盘当前内容备份为下一个 “-vM.bak”，再把所选备份的原始字节原子写回原文件。
   * 若当前磁盘内容与所选版本字节一致则不改写（unchanged）。
   */
  async restoreVersion(
    bookId: unknown,
    chapterId: unknown,
    version: unknown,
  ): Promise<RestoreVersionResult> {
    try {
      assertSafeId(bookId, '书籍标识');
      assertSafeId(chapterId, '章节标识');
      if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) {
        throw new Error('版本号无效');
      }
      const { targetPath } = this.locateChapter(bookId, chapterId);
      const result = await restoreBackupFile(targetPath, version);
      if (!result.ok) throw new Error(result.error);
      const decoded = decodeTextBuffer(result.raw);
      const chapter: ChapterContent = {
        bookId,
        chapterId,
        content: decoded.text,
        encoding: encodingLabel(decoded.encoding),
        eol: decoded.eol,
        mtimeMs: result.mtimeMs,
        size: result.size,
      };
      if (!result.unchanged) {
        await this.refreshLibrary(true);
      }
      return {
        ok: true,
        chapter,
        backup: result.backup ?? undefined,
        restoredVersion: version,
        unchanged: result.unchanged || undefined,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  setRead(bookId: unknown, chapterId: unknown, read: unknown): PersistedState {
    assertSafeId(bookId, '书籍标识');
    assertSafeId(chapterId, '章节标识');
    return this.stateStore.update((state) => {
      const progress = ensureBookProgress(state, bookId);
      if (read === true) progress.read[chapterId] = true;
      else delete progress.read[chapterId];
    });
  }

  recordPosition(bookId: unknown, chapterId: unknown): PersistedState {
    assertSafeId(bookId, '书籍标识');
    assertSafeId(chapterId, '章节标识');
    return this.stateStore.update((state) => {
      const progress = ensureBookProgress(state, bookId);
      progress.lastChapterId = chapterId;
      progress.lastOpenedAt = Date.now();
      state.lastBookId = bookId;
    });
  }

  updateUi(prefs: Partial<UiPrefs>): PersistedState {
    return this.stateStore.update((state) => {
      if (prefs.pageMode !== undefined) {
        state.pageMode = normalizePageMode(prefs.pageMode);
      }
      if (prefs.zoom !== undefined) {
        state.zoom = clampZoom(prefs.zoom);
      }
    });
  }
}
