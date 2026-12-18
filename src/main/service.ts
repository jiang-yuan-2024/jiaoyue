import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  BootstrapPayload,
  ChapterContent,
  ChapterVersionContent,
  ChapterVersionsResult,
  FinalizeResult,
  LibrarySnapshot,
  PersistedState,
  RestoreVersionResult,
  SaveChapterResult,
  SetBookTitleResult,
  UiPrefs,
} from '../shared/types';
import { decodeTextBuffer, encodingLabel } from './encoding';
import { TITLE_FILE_NAME, normalizeBookTitle, scanLibrary } from './library';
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
  private currentRoot: string;
  private refreshQueue: Promise<void> = Promise.resolve();
  private emitLibrary: ((snapshot: LibrarySnapshot) => void) | null = null;
  private readonly appVersion: string;

  constructor(options: AppServiceOptions) {
    this.appVersion = options.appVersion;
    this.stateStore = new StateStore(options.userDataDir);

    const state = this.stateStore.get();
    const envRoot = options.envLibraryRoot?.trim();
    let root: string | null = null;
    if (envRoot) {
      root = path.resolve(envRoot);
    } else if (state.libraryRoot) {
      root = state.libraryRoot;
    } else if (
      options.workspaceLibraryCandidate &&
      fs.existsSync(options.workspaceLibraryCandidate)
    ) {
      root = options.workspaceLibraryCandidate;
    } else {
      root = path.join(options.documentsDir, '校阅书库');
      fs.mkdirSync(root, { recursive: true });
    }

    this.currentRoot = root;
    if (state.libraryRoot !== root) {
      this.stateStore.update((draft) => {
        draft.libraryRoot = root;
      });
    }

    this.watcher = new LibraryWatcher(() => {
      void this.refreshLibrary(true);
    });
  }

  onLibraryUpdated(listener: (snapshot: LibrarySnapshot) => void): void {
    this.emitLibrary = listener;
  }

  async init(): Promise<void> {
    this.library = await scanLibrary(this.currentRoot, true);
    this.watcher.start(this.currentRoot);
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
    return {
      library: this.getCurrentLibrary(),
      state: this.stateStore.get(),
      appVersion: this.appVersion,
      watching: true,
    };
  }

  /** 串行重扫并广播，避免文件监听与手动刷新互相覆盖 */
  refreshLibrary(broadcast = true): Promise<LibrarySnapshot> {
    const run = async (): Promise<void> => {
      const root = this.currentRoot;
      const snapshot = await scanLibrary(root, true);
      if (root !== this.currentRoot) return; // 扫描期间已切换书库
      this.library = snapshot;
      if (broadcast) this.emitLibrary?.(snapshot);
    };
    this.refreshQueue = this.refreshQueue.then(run, run);
    return this.refreshQueue.then(() => this.getCurrentLibrary());
  }

  async switchLibrary(newRoot: string): Promise<LibrarySnapshot> {
    const root = path.resolve(newRoot);
    this.stateStore.update((draft) => {
      draft.libraryRoot = root;
    });
    this.currentRoot = root;
    this.watcher.start(root);
    return this.refreshLibrary(true);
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
      const useCustom = normalized.length > 0 && normalized !== book.id;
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
          return { ok: true, title: book.id, customTitle: false, unchanged: true, library };
        }
        await fsp.rm(target, { force: true });
      }

      const snapshot = await this.refreshLibrary(true);
      const updated = snapshot.books.find((item) => item.id === bookId);
      return {
        ok: true,
        title: updated?.title ?? (useCustom ? normalized : book.id),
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
