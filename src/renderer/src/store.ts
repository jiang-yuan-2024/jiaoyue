import { create } from 'zustand';
import type {
  BackupInfo,
  ChapterContent,
  LibrarySnapshot,
  PageMode,
  PersistedState,
} from '../../shared/types';
import { stripErrorPrefix } from './lib/format';
import { clampZoomValue } from './lib/layout';

export type NavKey = 'shelf' | 'recent' | 'final' | 'search';

export interface SaveConflict {
  diskMtimeMs: number;
}

/** 有未保存修改时请求离开当前章节/书本，先挂起等待用户确认 */
export type PendingLeave =
  | { kind: 'chapter'; chapterId: string; chapterTitle: string }
  | { kind: 'book' };

export interface AppState {
  ready: boolean;
  bootError: string | null;
  library: LibrarySnapshot | null;
  persisted: PersistedState | null;
  nav: NavKey;
  shelfQuery: string;
  settingsOpen: boolean;
  activeBookId: string | null;
  activeChapterId: string | null;
  chapter: ChapterContent | null;
  chapterLoading: boolean;
  chapterError: string | null;
  pageMode: PageMode;
  zoom: number;
  notice: string | null;
  noticeSub: string | null;
  busy: boolean;

  /** 编辑器当前正文（已保存或未保存都以它为准） */
  draft: string;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  lastSavedAt: number | null;
  lastBackup: BackupInfo | null;
  conflict: SaveConflict | null;
  /** 递增表示编辑器 DOM 需要按最新 draft 重建（切章 / 外部重载 / 恢复版本 / 还原草稿） */
  docEpoch: number;
  /** 有未保存修改时切章 / 返回书架，挂起等待用户选择“保存并继续 / 放弃并继续 / 取消” */
  pendingLeave: PendingLeave | null;
  /** 正在写入 / 替换 “定稿/” 中的章节副本 */
  finalizing: boolean;
  /** 版本历史抽屉是否打开 */
  historyOpen: boolean;
  /** 当前章的历史备份数量（顶栏“历史”按钮角标） */
  versionCount: number;

  init: () => Promise<void>;
  applyLibrary: (snapshot: LibrarySnapshot) => Promise<void>;
  openBook: (bookId: string) => void;
  closeBook: () => void;
  loadChapter: (chapterId: string) => Promise<void>;
  toggleRead: (chapterId: string) => Promise<void>;
  markRead: (chapterId: string) => Promise<void>;
  onEditorInput: (text: string) => void;
  /** 手动保存（Ctrl+S / 保存按钮 / 保存并继续）；不再自动保存 */
  flushSave: (options?: { force?: boolean; manual?: boolean }) => Promise<boolean>;
  resolveConflictLoadDisk: () => Promise<void>;
  resolveConflictOverwrite: () => Promise<void>;
  /** 放弃未保存的修改，恢复为磁盘当前版本 */
  revertDraft: () => Promise<void>;
  /** 离开确认条：先保存再继续 */
  confirmPendingLeaveSave: () => Promise<void>;
  /** 离开确认条：放弃未保存修改并继续 */
  confirmPendingLeaveDiscard: () => Promise<void>;
  cancelPendingLeave: () => void;
  openHistory: () => void;
  closeHistory: () => void;
  /** 恢复指定历史版本（恢复前会先备份磁盘当前版本） */
  restoreVersion: (version: number) => Promise<boolean>;
  /**
   * 定稿：把当前章节文件复制到 书目录/定稿/<章名>。
   * 有未保存修改时先保存；定稿副本已存在时再次点击会替换为当前正文；定稿后正文仍可继续修改。
   */
  finalizeCurrent: () => Promise<void>;
  refreshVersionCount: () => Promise<void>;
  setPageMode: (mode: PageMode) => void;
  setZoom: (zoom: number) => void;
  setNav: (nav: NavKey) => void;
  setShelfQuery: (query: string) => void;
  setSettingsOpen: (open: boolean) => void;
  rescan: () => Promise<void>;
  /** 追加一个或多个书库目录（不覆盖已有书架） */
  addLibrary: () => Promise<void>;
  /** 从书库列表移除目录（不删除文件） */
  removeLibraryRoot: (rootPath: string) => Promise<boolean>;
  /** 从书库移除作品：只隐藏，不删除文件 */
  removeBook: (bookId: string) => Promise<boolean>;
  /** 把已移除的作品重新加入书库 */
  restoreBook: (bookPath: string) => Promise<boolean>;
  /** 修改书名：写进书目录的 title.txt（不改目录名）；留空或等于目录名则删除 title.txt 恢复目录名 */
  renameBook: (bookId: string, title: string) => Promise<boolean>;
  pushNotice: (message: string, sub?: string) => void;
}

let bootStarted = false;
let unsubscribeLibrary: (() => void) | null = null;
let loadSeq = 0;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let reloadKey: string | null = null;
let saveChain: Promise<unknown> = Promise.resolve();
const selfSavedMtimes = new Map<string, number>();

function errorText(error: unknown): string {
  if (error instanceof Error) return stripErrorPrefix(error.message);
  return stripErrorPrefix(String(error));
}

function basenameOf(target: string): string {
  const parts = target.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? target;
}

function saveKey(bookId: string, chapterId: string): string {
  return `${bookId}\u0000${chapterId}`;
}

export const useApp = create<AppState>()((set, get) => ({
  ready: false,
  bootError: null,
  library: null,
  persisted: null,
  nav: 'shelf',
  shelfQuery: '',
  settingsOpen: false,
  activeBookId: null,
  activeChapterId: null,
  chapter: null,
  chapterLoading: false,
  chapterError: null,
  pageMode: 'auto',
  zoom: 1,
  notice: null,
  noticeSub: null,
  busy: false,

  draft: '',
  dirty: false,
  saving: false,
  saveError: null,
  lastSavedAt: null,
  lastBackup: null,
  conflict: null,
  docEpoch: 0,
  pendingLeave: null,
  finalizing: false,
  historyOpen: false,
  versionCount: 0,

  init: async () => {
    if (bootStarted) return;
    bootStarted = true;
    try {
      const boot = await window.jiaoyue.bootstrap();
      set({
        ready: true,
        bootError: null,
        library: boot.library,
        persisted: boot.state,
        pageMode: boot.state.pageMode,
        zoom: boot.state.zoom,
      });
      unsubscribeLibrary?.();
      unsubscribeLibrary = window.jiaoyue.onLibraryUpdated((snapshot) => {
        void get().applyLibrary(snapshot);
      });
    } catch (error) {
      set({ ready: true, bootError: errorText(error) });
    }
  },

  applyLibrary: async (snapshot) => {
    const previousTitle = get().library?.books.find((item) => item.id === get().activeBookId)?.title;
    set({ library: snapshot });
    const { activeBookId, activeChapterId, chapter } = get();
    if (!activeBookId || !activeChapterId) return;
    // 保存进行中：本次刷新由 flushSave 的结果接管，避免把自己的写入误判为外部修改
    if (get().saving) return;

    const book = snapshot.books.find((item) => item.id === activeBookId);
    if (!book) {
      get().pushNotice(`《${previousTitle ?? activeBookId}》已不在书库中，已返回书架`);
      get().closeBook();
      return;
    }

    const meta = book.chapters.find((item) => item.id === activeChapterId);
    if (!meta) {
      loadSeq += 1;
      set({
        chapter: null,
        draft: '',
        dirty: false,
        saving: false,
        conflict: null,
        pendingLeave: null,
        historyOpen: false,
        saveError: null,
        chapterLoading: false,
        chapterError: '这一章已不在书库中（可能被移动、改名或删除），请从左侧选择其他章节。',
      });
      return;
    }

    if (!chapter || chapter.chapterId !== activeChapterId) return;
    if (meta.mtimeMs === chapter.mtimeMs) return;

    const selfMtime = selfSavedMtimes.get(saveKey(activeBookId, activeChapterId));
    if (selfMtime !== undefined && meta.mtimeMs === selfMtime) {
      set({ chapter: { ...chapter, mtimeMs: meta.mtimeMs, size: meta.size } });
      return;
    }

    // 外部改动：有未保存的本地修改时进入冲突流程，否则静默重载
    if (get().dirty || get().conflict) {
      if (!get().conflict) {
        set({ conflict: { diskMtimeMs: meta.mtimeMs }, pendingLeave: null });
        get().pushNotice(
          '检测到外部修改，与你未保存的编辑冲突',
          '请选择“载入磁盘版本”或“保留我的修改并覆盖”',
        );
      }
      return;
    }

    const key = `${activeBookId}/${activeChapterId}@${meta.mtimeMs}`;
    if (reloadKey === key) return;
    reloadKey = key;
    try {
      const fresh = await window.jiaoyue.getChapter(activeBookId, activeChapterId);
      if (get().activeBookId !== activeBookId || get().activeChapterId !== activeChapterId) {
        return;
      }
      if (get().saving) return;
      // 读取期间用户开始编辑：改为冲突，不覆盖本地草稿
      if (get().dirty && get().chapter?.mtimeMs === chapter.mtimeMs) {
        set({ conflict: { diskMtimeMs: fresh.mtimeMs }, pendingLeave: null });
        return;
      }
      set({
        chapter: fresh,
        draft: fresh.content,
        dirty: false,
        conflict: null,
        saveError: null,
        chapterError: null,
        chapterLoading: false,
        docEpoch: get().docEpoch + 1,
      });
      get().pushNotice('检测到磁盘上的新改动，正文已自动刷新', '当前章节已重新载入，可继续审阅');
      void get().refreshVersionCount();
    } catch {
      // 文件可能正在写入或刚被删除，下一次监听事件会再次尝试
    } finally {
      if (reloadKey === key) reloadKey = null;
    }
  },

  openBook: (bookId) => {
    const { library, persisted } = get();
    const book = library?.books.find((item) => item.id === bookId);
    if (!book || book.chapters.length === 0) return;
    const progress = persisted?.books[bookId];
    const lastId = progress?.lastChapterId;
    const targetId =
      lastId && book.chapters.some((item) => item.id === lastId)
        ? lastId
        : book.chapters[0].id;
    loadSeq += 1;
    set({
      activeBookId: bookId,
      activeChapterId: targetId,
      chapter: null,
      chapterLoading: true,
      chapterError: null,
      notice: null,
      noticeSub: null,
      draft: '',
      dirty: false,
      saving: false,
      saveError: null,
      lastSavedAt: null,
      lastBackup: null,
      conflict: null,
      pendingLeave: null,
      finalizing: false,
      historyOpen: false,
      versionCount: 0,
    });
    void get().loadChapter(targetId);
  },

  closeBook: () => {
    const state = get();
    if (!state.activeBookId) return;

    const doClose = () => {
      loadSeq += 1;
      reloadKey = null;
      set({
        activeBookId: null,
        activeChapterId: null,
        chapter: null,
        chapterLoading: false,
        chapterError: null,
        notice: null,
        noticeSub: null,
        draft: '',
        dirty: false,
        saving: false,
        saveError: null,
        lastSavedAt: null,
        lastBackup: null,
        conflict: null,
        pendingLeave: null,
        finalizing: false,
        historyOpen: false,
        versionCount: 0,
      });
    };

    if (state.conflict) {
      get().pushNotice(
        '当前章节有外部修改冲突未处理',
        '请先选择“载入磁盘版本”或“保留我的修改并覆盖”，再返回书架',
      );
      return;
    }
    if (state.dirty) {
      // 已取消自动保存：先让用户选择保存 / 放弃 / 取消
      set({ pendingLeave: { kind: 'book' }, historyOpen: false });
      return;
    }
    doClose();
  },

  loadChapter: async (chapterId) => {
    const current = get();
    const bookId = current.activeBookId;
    if (!bookId) return;

    // 有未保存修改时切章：挂起，等用户确认“保存并继续 / 放弃并继续 / 取消”
    if (current.activeChapterId && current.activeChapterId !== chapterId) {
      if (current.conflict) {
        get().pushNotice(
          '当前章节有外部修改冲突未处理',
          '请先选择“载入磁盘版本”或“保留我的修改并覆盖”，再切换章节',
        );
        return;
      }
      if (current.dirty) {
        const meta = current.library?.books
          .find((item) => item.id === bookId)
          ?.chapters.find((item) => item.id === chapterId);
        set({
          pendingLeave: {
            kind: 'chapter',
            chapterId,
            chapterTitle: meta?.title ?? chapterId,
          },
          historyOpen: false,
        });
        return;
      }
    }

    const seq = ++loadSeq;
    const switching = get().activeChapterId !== chapterId || get().chapter?.chapterId !== chapterId;
    set({
      activeChapterId: chapterId,
      chapterLoading: true,
      chapterError: null,
      conflict: null,
      pendingLeave: null,
      historyOpen: false,
      ...(switching
        ? {
            chapter: null,
            draft: '',
            dirty: false,
            saving: false,
            saveError: null,
            lastSavedAt: null,
            lastBackup: null,
            finalizing: false,
            versionCount: 0,
          }
        : null),
    });

    try {
      const chapter = await window.jiaoyue.getChapter(bookId, chapterId);
      if (seq !== loadSeq || get().activeBookId !== bookId) return;
      set({
        chapter,
        draft: chapter.content,
        dirty: false,
        saving: false,
        saveError: null,
        conflict: null,
        lastSavedAt: null,
        lastBackup: null,
        docEpoch: get().docEpoch + 1,
        chapterLoading: false,
        chapterError: null,
      });
      try {
        const persisted = await window.jiaoyue.recordPosition(bookId, chapterId);
        if (seq === loadSeq) set({ persisted });
      } catch {
        // 记录阅读位置失败不影响阅读
      }
      void get().refreshVersionCount();
    } catch (error) {
      if (seq !== loadSeq) return;
      set({
        chapter: null,
        draft: '',
        dirty: false,
        chapterLoading: false,
        chapterError: errorText(error),
      });
    }
  },

  onEditorInput: (text) => {
    const state = get();
    const { chapter, activeBookId, activeChapterId } = state;
    if (!chapter || !activeBookId || chapter.chapterId !== activeChapterId) return;
    const dirty = text !== chapter.content;
    // 只更新草稿与脏标记，不自动保存；由 Ctrl+S / 保存按钮 / 离开确认触发写入
    set({ draft: text, dirty, saveError: null });
  },

  flushSave: async (options = {}) => {
    const { force = false, manual = false } = options;

    const run = async (): Promise<boolean> => {
      const state = get();
      const { activeBookId, activeChapterId, chapter, draft, dirty, conflict } = state;
      if (!activeBookId || !activeChapterId || !chapter) return true;
      if (!dirty && !force) {
        if (manual) get().pushNotice('正文没有未保存的修改', '已是最新版本');
        return true;
      }
      if (conflict && !force) {
        if (manual) {
          get().pushNotice(
            '磁盘上的正文有外部改动，暂不能覆盖保存',
            '请先在冲突提示条中选择“载入磁盘版本”或“保留我的修改并覆盖”',
          );
        }
        return false;
      }

      set({ saving: true, saveError: null });
      try {
        const result = await window.jiaoyue.saveChapter(
          activeBookId,
          activeChapterId,
          draft,
          chapter.mtimeMs,
          force,
        );
        const stillHere =
          get().activeBookId === activeBookId && get().activeChapterId === activeChapterId;

        if (!result.ok) {
          if (result.conflict) {
            if (stillHere) {
              set({
                saving: false,
                conflict: { diskMtimeMs: result.conflict.diskMtimeMs },
                pendingLeave: null,
                dirty: get().draft !== chapter.content,
              });
              get().pushNotice(
                '保存前发现磁盘文件被外部修改',
                '请选择“载入磁盘版本”或“保留我的修改并覆盖”（覆盖前会先备份磁盘版本）',
              );
            }
            return false;
          }
          const message = result.error ?? '未知错误';
          if (stillHere) {
            set({ saving: false, saveError: message });
            get().pushNotice(`保存失败：${message}`, '修改仍保留在编辑器中，可稍后按 Ctrl+S 重试');
          }
          return false;
        }

        const saved = result.chapter;
        if (!saved) {
          if (stillHere) set({ saving: false, saveError: '保存返回结果不完整' });
          return false;
        }
        selfSavedMtimes.set(saveKey(activeBookId, activeChapterId), saved.mtimeMs);
        if (stillHere) {
          const latestDraft = get().draft;
          const stillDirty = latestDraft !== saved.content;
          set({
            chapter: saved,
            saving: false,
            dirty: stillDirty,
            saveError: null,
            conflict: null,
            lastSavedAt: Date.now(),
            lastBackup: result.backup ?? null,
          });
          if (manual) {
            const backupName = result.backup?.fileName ?? '（无备份）';
            get().pushNotice(
              `已保存，原稿备份为 ${backupName}`,
              `最新正文已写入 ${saved.chapterId} · 旧备份不覆盖`,
            );
          }
          void get().refreshVersionCount();
        }
        return true;
      } catch (error) {
        const message = errorText(error);
        if (get().activeBookId === activeBookId && get().activeChapterId === activeChapterId) {
          set({ saving: false, saveError: message });
          get().pushNotice(`保存失败：${message}`, '修改仍保留在编辑器中，可稍后按 Ctrl+S 重试');
        }
        return false;
      }
    };

    const chained = saveChain.then(run, run);
    saveChain = chained.catch(() => undefined);
    return chained;
  },

  resolveConflictLoadDisk: async () => {
    const { activeBookId, activeChapterId } = get();
    if (!activeBookId || !activeChapterId) return;
    try {
      const fresh = await window.jiaoyue.getChapter(activeBookId, activeChapterId);
      if (get().activeBookId !== activeBookId || get().activeChapterId !== activeChapterId) return;
      set({
        chapter: fresh,
        draft: fresh.content,
        dirty: false,
        saving: false,
        conflict: null,
        pendingLeave: null,
        saveError: null,
        lastSavedAt: null,
        lastBackup: null,
        docEpoch: get().docEpoch + 1,
      });
      get().pushNotice(
        '已载入磁盘版本，本地未保存的修改已放弃',
        `${fresh.chapterId} 现以磁盘内容为准`,
      );
      void get().refreshVersionCount();
    } catch (error) {
      get().pushNotice(`载入磁盘版本失败：${errorText(error)}`, '请稍后重试');
    }
  },

  resolveConflictOverwrite: async () => {
    const ok = await get().flushSave({ force: true, manual: true });
    if (ok) {
      // 覆盖成功后 flushSave 已给出“已保存，原稿备份为 …”提示
      set({ pendingLeave: null });
      return;
    }
    if (!get().conflict) {
      get().pushNotice('覆盖保存失败，修改仍在编辑器中', '可重试或选择载入磁盘版本');
    }
  },

  revertDraft: async () => {
    const { activeBookId, activeChapterId, saving, dirty, conflict } = get();
    if (!activeBookId || !activeChapterId || saving) return;
    if (!dirty && !conflict) {
      get().pushNotice('正文没有未保存的修改', '当前已是磁盘上的内容');
      return;
    }
    try {
      const fresh = await window.jiaoyue.getChapter(activeBookId, activeChapterId);
      if (get().activeBookId !== activeBookId || get().activeChapterId !== activeChapterId) return;
      set({
        chapter: fresh,
        draft: fresh.content,
        dirty: false,
        saving: false,
        conflict: null,
        pendingLeave: null,
        saveError: null,
        docEpoch: get().docEpoch + 1,
      });
      get().pushNotice('已放弃未保存的修改，恢复为磁盘当前版本', `${fresh.chapterId} 未被改写`);
      void get().refreshVersionCount();
    } catch (error) {
      get().pushNotice(`恢复磁盘版本失败：${errorText(error)}`, '请稍后重试');
    }
  },

  confirmPendingLeaveSave: async () => {
    const pending = get().pendingLeave;
    if (!pending) return;
    set({ pendingLeave: null });
    const ok = await get().flushSave({ manual: true });
    if (!ok) {
      if (!get().conflict) {
        get().pushNotice('保存失败，仍停留在当前章节', '修改保留在编辑器中，可稍后重试');
      }
      return;
    }
    if (pending.kind === 'book') {
      get().closeBook();
      return;
    }
    if (get().activeChapterId === pending.chapterId) return;
    await get().loadChapter(pending.chapterId);
  },

  confirmPendingLeaveDiscard: async () => {
    const pending = get().pendingLeave;
    if (!pending) return;
    // 先清掉脏标记，再复用正常切章 / 关书流程（不写盘、不产生备份）
    set({ pendingLeave: null, dirty: false });
    if (pending.kind === 'book') {
      get().closeBook();
      return;
    }
    if (get().activeChapterId === pending.chapterId) return;
    await get().loadChapter(pending.chapterId);
  },

  cancelPendingLeave: () => set({ pendingLeave: null }),

  openHistory: () => {
    if (!get().activeChapterId) return;
    set({ historyOpen: true, pendingLeave: null });
    void get().refreshVersionCount();
  },

  closeHistory: () => set({ historyOpen: false }),

  restoreVersion: async (version) => {
    const state = get();
    const { activeBookId, activeChapterId, chapter, saving } = state;
    if (!activeBookId || !activeChapterId || !chapter || saving) return false;
    set({ saving: true, saveError: null });
    try {
      const result = await window.jiaoyue.restoreVersion(activeBookId, activeChapterId, version);
      const stillHere =
        get().activeBookId === activeBookId && get().activeChapterId === activeChapterId;
      if (!result.ok || !result.chapter) {
        const message = result.error ?? '恢复失败';
        if (stillHere) {
          set({ saving: false, saveError: message });
          get().pushNotice(`恢复版本 v${version} 失败：${message}`, '磁盘文件未被改写');
        }
        return false;
      }
      const restored = result.chapter;
      selfSavedMtimes.set(saveKey(activeBookId, activeChapterId), restored.mtimeMs);
      if (stillHere) {
        set({
          chapter: restored,
          draft: restored.content,
          dirty: false,
          saving: false,
          saveError: null,
          conflict: null,
          pendingLeave: null,
          historyOpen: false,
          docEpoch: get().docEpoch + 1,
          lastSavedAt: Date.now(),
          lastBackup: result.backup ?? (result.unchanged ? get().lastBackup : null),
        });
        if (result.unchanged) {
          get().pushNotice(
            `当前正文已经是版本 v${version}`,
            '磁盘内容与所选备份一致，未产生新备份',
          );
        } else {
          get().pushNotice(
            `已恢复为版本 v${version}`,
            result.backup
              ? `恢复前的内容已备份为 ${result.backup.fileName}，可再次回退或另选版本`
              : '已写回磁盘',
          );
        }
        void get().refreshVersionCount();
      }
      return true;
    } catch (error) {
      const message = errorText(error);
      if (get().activeBookId === activeBookId && get().activeChapterId === activeChapterId) {
        set({ saving: false, saveError: message });
        get().pushNotice(`恢复版本 v${version} 失败：${message}`, '磁盘文件未被改写');
      }
      return false;
    }
  },

  finalizeCurrent: async () => {
    const state = get();
    const { activeBookId, activeChapterId, chapter } = state;
    if (!activeBookId || !activeChapterId || !chapter) return;
    if (state.finalizing || state.saving) return;
    if (state.conflict) {
      get().pushNotice(
        '当前章节有外部修改冲突未处理',
        '请先选择“载入磁盘版本”或“保留我的修改并覆盖”，再定稿',
      );
      return;
    }

    set({ finalizing: true });
    try {
      // 有未保存修改：先按正常流程保存（原稿备份为 -vN.bak），再把最新文件复制到 “定稿/”
      const wasDirty = get().dirty;
      if (wasDirty) {
        const saved = await get().flushSave({ manual: true });
        if (!saved) return;
      }
      if (get().activeBookId !== activeBookId || get().activeChapterId !== activeChapterId) {
        return;
      }

      const result = await window.jiaoyue.finalizeChapter(activeBookId, activeChapterId);
      if (!result.ok) {
        get().pushNotice(
          `定稿失败：${result.error ?? '未知错误'}`,
          '章节原文件未被改动，可稍后重试',
        );
        return;
      }

      const target = result.fileName ?? `定稿/${activeChapterId}`;
      const backupNote =
        wasDirty && get().lastBackup ? `；保存时原稿已备份为 ${get().lastBackup!.fileName}` : '';
      if (result.action === 'created') {
        get().pushNotice(
          `已定稿：复制到 ${target}`,
          `定稿标志只表示已存入“定稿”文件夹，正文仍可继续修改${backupNote}`,
        );
      } else if (result.action === 'replaced') {
        get().pushNotice(
          `已重新定稿：${target} 已替换为当前正文`,
          `旧定稿副本已被覆盖；正文章节不受影响，仍可继续修改${backupNote}`,
        );
      } else {
        get().pushNotice(
          '定稿副本已是最新',
          `${target} 与当前正文完全一致，未重复写入${backupNote}`,
        );
      }
    } catch (error) {
      get().pushNotice(
        `定稿失败：${errorText(error)}`,
        '章节原文件未被改动，可稍后重试',
      );
    } finally {
      set({ finalizing: false });
    }
  },

  refreshVersionCount: async () => {
    const { activeBookId, activeChapterId } = get();
    if (!activeBookId || !activeChapterId) return;
    try {
      const result = await window.jiaoyue.listVersions(activeBookId, activeChapterId);
      if (get().activeBookId === activeBookId && get().activeChapterId === activeChapterId) {
        set({ versionCount: result.versions.length });
      }
    } catch {
      // 仅用于角标提示，失败时保持旧值
    }
  },

  toggleRead: async (chapterId) => {
    const { activeBookId, persisted } = get();
    if (!activeBookId) return;
    const current = !!persisted?.books[activeBookId]?.read[chapterId];
    try {
      const next = await window.jiaoyue.setRead(activeBookId, chapterId, !current);
      set({ persisted: next });
    } catch (error) {
      get().pushNotice(`更新已读状态失败：${errorText(error)}`);
    }
  },

  markRead: async (chapterId) => {
    const { activeBookId, persisted } = get();
    if (!activeBookId) return;
    if (persisted?.books[activeBookId]?.read[chapterId]) return;
    try {
      const next = await window.jiaoyue.setRead(activeBookId, chapterId, true);
      set({ persisted: next });
    } catch {
      // 忽略：下次滚到章末还会再试
    }
  },

  setPageMode: (mode) => {
    set({ pageMode: mode });
    void window.jiaoyue
      .updateUi({ pageMode: mode })
      .then((persisted) => set({ persisted }))
      .catch(() => undefined);
  },

  setZoom: (zoom) => {
    const next = clampZoomValue(zoom);
    if (next === get().zoom) return;
    set({ zoom: next });
    void window.jiaoyue
      .updateUi({ zoom: next })
      .then((persisted) => set({ persisted }))
      .catch(() => undefined);
  },

  setNav: (nav) => set({ nav }),
  setShelfQuery: (query) => set({ shelfQuery: query }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),

  rescan: async () => {
    set({ busy: true });
    try {
      const snapshot = await window.jiaoyue.rescanLibrary();
      set({ library: snapshot });
      get().pushNotice('已重新扫描书库');
    } catch (error) {
      get().pushNotice(`扫描失败：${errorText(error)}`);
    } finally {
      set({ busy: false });
    }
  },

  addLibrary: async () => {
    set({ busy: true });
    try {
      const result = await window.jiaoyue.addLibrary();
      if (result.canceled) return;
      if (result.error) {
        get().pushNotice(`添加书库失败：${result.error}`, '书库列表未改动');
        return;
      }
      if (result.library) set({ library: result.library });
      if (result.state) set({ persisted: result.state });
      const total = result.library?.books.length ?? get().library?.books.length ?? 0;
      if (result.added.length === 0) {
        get().pushNotice(
          '所选文件夹已经在书库里',
          result.skipped.length > 0 ? result.skipped.join('、') : '没有添加新的书库目录',
        );
        return;
      }
      if (result.added.length === 1) {
        get().pushNotice(
          `已添加书库：${basenameOf(result.added[0])}`,
          `目录：${result.added[0]} · 书架现有 ${total} 部作品`,
        );
      } else {
        get().pushNotice(
          `已添加 ${result.added.length} 个书库目录`,
          `书架现有 ${total} 部作品${result.skipped.length ? `；${result.skipped.length} 个已在书库中` : ''}`,
        );
      }
    } catch (error) {
      get().pushNotice(`添加书库失败：${errorText(error)}`, '书库列表未改动');
    } finally {
      set({ busy: false });
    }
  },

  removeLibraryRoot: async (rootPath) => {
    set({ busy: true });
    try {
      const result = await window.jiaoyue.removeLibraryRoot(rootPath);
      if (!result.ok) {
        get().pushNotice(`移除书库目录失败：${result.error ?? '未知错误'}`, '书库列表未改动');
        return false;
      }
      if (result.library) set({ library: result.library });
      if (result.state) set({ persisted: result.state });
      get().pushNotice(
        '已从书库列表移除目录',
        `${result.removed ?? rootPath} · 未删除任何文件`,
      );
      return true;
    } catch (error) {
      get().pushNotice(`移除书库目录失败：${errorText(error)}`, '书库列表未改动');
      return false;
    } finally {
      set({ busy: false });
    }
  },

  removeBook: async (bookId) => {
    try {
      const result = await window.jiaoyue.removeBook(bookId);
      if (!result.ok) {
        get().pushNotice(`从书库移除失败：${result.error ?? '未知错误'}`, '作品仍在书架上');
        return false;
      }
      if (result.library) set({ library: result.library });
      if (result.state) set({ persisted: result.state });
      get().pushNotice(
        `已从书库移除《${result.title ?? ''}》`,
        '未删除文件，仍在原目录；可在「设置 → 已移除的作品」里重新加入',
      );
      return true;
    } catch (error) {
      get().pushNotice(`从书库移除失败：${errorText(error)}`, '作品仍在书架上');
      return false;
    }
  },

  restoreBook: async (bookPath) => {
    try {
      const result = await window.jiaoyue.restoreBook(bookPath);
      if (!result.ok) {
        get().pushNotice(`重新加入失败：${result.error ?? '未知错误'}`, '移除记录保持原样');
        return false;
      }
      if (result.library) set({ library: result.library });
      if (result.state) set({ persisted: result.state });
      if (result.restored) {
        get().pushNotice(`已重新加入《${result.title ?? ''}》`, '文件未改动，阅读进度仍保留');
      } else {
        get().pushNotice('已清除移除记录，但未找到作品文件夹', result.error ?? '可能已被移动或删除');
      }
      return true;
    } catch (error) {
      get().pushNotice(`重新加入失败：${errorText(error)}`, '移除记录保持原样');
      return false;
    }
  },

  renameBook: async (bookId, title) => {
    try {
      const result = await window.jiaoyue.setBookTitle(bookId, title);
      if (!result.ok) {
        get().pushNotice(`修改书名失败：${result.error ?? '未知错误'}`, '书名未改动');
        return false;
      }
      if (result.library) set({ library: result.library });
      if (result.customTitle) {
        get().pushNotice(
          result.unchanged ? `书名没有变化：仍为《${result.title}》` : `书名已改为《${result.title}》`,
          result.unchanged
            ? `title.txt 已经是这个书名，未重复写入`
            : `已写入 ${bookId} 目录下的 title.txt，目录名保持不变`,
        );
      } else if (result.unchanged) {
        get().pushNotice(
          `书名没有变化：仍显示目录名《${result.title}》`,
          `${bookId} 目录下没有 title.txt，无需改动`,
        );
      } else {
        get().pushNotice(
          `已恢复显示目录名《${result.title}》`,
          `已删除 ${bookId} 目录下的 title.txt`,
        );
      }
      return true;
    } catch (error) {
      get().pushNotice(`修改书名失败：${errorText(error)}`, '书名未改动');
      return false;
    }
  },

  pushNotice: (message, sub) => {
    if (noticeTimer) clearTimeout(noticeTimer);
    set({ notice: message, noticeSub: sub ?? null });
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      set({ notice: null, noticeSub: null });
    }, 2600);
  },
}));
