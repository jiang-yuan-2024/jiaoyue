import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageMode } from '../../../shared/types';
import { ChapterStage } from '../components/ChapterStage';
import { VersionHistory } from '../components/VersionHistory';
import {
  IconBack,
  IconCheck,
  IconFinalize,
  IconHistory,
  IconInfo,
  IconSave,
} from '../components/Icons';
import {
  bookFormatLabel,
  coverPaletteIndex,
  formatClock,
  formatCount,
  stripErrorPrefix,
} from '../lib/format';
import { bookReadCount } from '../lib/progress';
import { useApp } from '../store';

type ChapterFilter = 'all' | 'unread' | 'read' | 'final';

const FILTER_LABELS: { key: ChapterFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'unread', label: '未读' },
  { key: 'read', label: '已读' },
  { key: 'final', label: '定稿' },
];

const PAGE_MODES: { mode: 1 | 2 | 3; label: string }[] = [
  { mode: 1, label: '单页' },
  { mode: 2, label: '双页' },
  { mode: 3, label: '三页' },
];

export function ReviewPage() {
  const library = useApp((state) => state.library)!;
  const persisted = useApp((state) => state.persisted);
  const activeBookId = useApp((state) => state.activeBookId)!;
  const activeChapterId = useApp((state) => state.activeChapterId);
  const chapter = useApp((state) => state.chapter);
  const chapterLoading = useApp((state) => state.chapterLoading);
  const chapterError = useApp((state) => state.chapterError);
  const pageMode = useApp((state) => state.pageMode);
  const zoom = useApp((state) => state.zoom);
  const closeBook = useApp((state) => state.closeBook);
  const loadChapter = useApp((state) => state.loadChapter);
  const toggleRead = useApp((state) => state.toggleRead);
  const markRead = useApp((state) => state.markRead);
  const setPageMode = useApp((state) => state.setPageMode);
  const setZoom = useApp((state) => state.setZoom);

  const draft = useApp((state) => state.draft);
  const dirty = useApp((state) => state.dirty);
  const saving = useApp((state) => state.saving);
  const conflict = useApp((state) => state.conflict);
  const lastBackup = useApp((state) => state.lastBackup);
  const lastSavedAt = useApp((state) => state.lastSavedAt);
  const docEpoch = useApp((state) => state.docEpoch);
  const pendingLeave = useApp((state) => state.pendingLeave);
  const finalizing = useApp((state) => state.finalizing);
  const finalizeCurrent = useApp((state) => state.finalizeCurrent);
  const historyOpen = useApp((state) => state.historyOpen);
  const versionCount = useApp((state) => state.versionCount);
  const onEditorInput = useApp((state) => state.onEditorInput);
  const flushSave = useApp((state) => state.flushSave);
  const resolveConflictLoadDisk = useApp((state) => state.resolveConflictLoadDisk);
  const resolveConflictOverwrite = useApp((state) => state.resolveConflictOverwrite);
  const confirmPendingLeaveSave = useApp((state) => state.confirmPendingLeaveSave);
  const confirmPendingLeaveDiscard = useApp((state) => state.confirmPendingLeaveDiscard);
  const cancelPendingLeave = useApp((state) => state.cancelPendingLeave);
  const openHistory = useApp((state) => state.openHistory);

  const [filter, setFilter] = useState<ChapterFilter>('all');
  const [pageCount, setPageCount] = useState(0);
  const [effectiveCount, setEffectiveCount] = useState(1);
  const listRef = useRef<HTMLDivElement>(null);

  const book = library.books.find((item) => item.id === activeBookId);

  useEffect(() => {
    setFilter('all');
  }, [activeBookId]);

  const chapters = book?.chapters ?? [];
  const chapterIndex = chapters.findIndex((item) => item.id === activeChapterId);
  const chapterMeta = chapterIndex >= 0 ? chapters[chapterIndex] : null;
  const progress = book ? persisted?.books[book.id] : undefined;
  const readCount = book ? bookReadCount(book, progress) : 0;

  const chapterIsRead = !!progress?.read[activeChapterId ?? ''];

  const counts: Record<ChapterFilter, number> = useMemo(
    () => ({
      all: chapters.length,
      unread: chapters.length - readCount,
      read: readCount,
      final: chapters.filter((item) => item.finalized).length,
    }),
    [chapters, readCount],
  );

  const visibleChapters = useMemo(
    () =>
      chapters.filter((item) => {
        if (filter === 'read') return !!progress?.read[item.id];
        if (filter === 'unread') return !progress?.read[item.id];
        if (filter === 'final') return item.finalized;
        return true;
      }),
    [chapters, filter, progress],
  );

  useEffect(() => {
    const element = listRef.current?.querySelector<HTMLElement>('.ch-item.active');
    element?.scrollIntoView({ block: 'nearest' });
  }, [activeChapterId, filter, activeBookId]);

  // Ctrl / Cmd + S 立即保存（编辑区聚焦时也生效）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void flushSave({ manual: true });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flushSave]);

  // Ctrl / Cmd + ↑ / ↓ 切换章节
  useEffect(() => {
    if (!book) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const currentIndex = book.chapters.findIndex((item) => item.id === activeChapterId);
      if (currentIndex < 0) return;
      const nextIndex = event.key === 'ArrowUp' ? currentIndex - 1 : currentIndex + 1;
      if (nextIndex < 0 || nextIndex >= book.chapters.length) return;
      event.preventDefault();
      void loadChapter(book.chapters[nextIndex].id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [book, activeChapterId, loadChapter]);

  const handleRead = useCallback(
    (chapterId: string) => {
      void markRead(chapterId);
    },
    [markRead],
  );

  const handleRetry = useCallback(() => {
    if (activeChapterId) void loadChapter(activeChapterId);
  }, [activeChapterId, loadChapter]);

  const handleStageLayout = useCallback((count: number) => {
    setEffectiveCount(count);
  }, []);

  if (!book) {
    return (
      <div className="review-app">
        <div className="stage-note review-missing" role="alert">
          <div className="note-icon">!</div>
          <h3>这本书已不在当前书库中</h3>
          <p>书库文件夹可能被移动或改名，请返回书架重新选择。</p>
          <div className="note-actions">
            <button type="button" className="btn-primary" onClick={closeBook}>
              返回书架
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeModeCount = pageMode === 'auto' ? effectiveCount : pageMode;
  const errorText = chapterError ? stripErrorPrefix(chapterError) : null;

  const saveStatus: 'conflict' | 'saving' | 'dirty' | 'saved' | 'idle' = conflict
    ? 'conflict'
    : saving
      ? 'saving'
      : dirty
        ? 'dirty'
        : lastSavedAt
          ? 'saved'
          : 'idle';
  const saveLabel =
    saveStatus === 'conflict'
      ? '有外部改动'
      : saveStatus === 'saving'
        ? '保存中…'
        : saveStatus === 'dirty'
          ? '未保存 · Ctrl S 保存'
          : saveStatus === 'saved'
            ? `已保存 ${formatClock(lastSavedAt ?? Date.now())}${lastBackup ? ` · 备份 v${lastBackup.version}` : ''}`
            : '可编辑';
  const saveTitle =
    saveStatus === 'conflict'
      ? '磁盘上的文件被外部修改，请先在冲突提示条中选择处理方式'
      : saveStatus === 'saved' && lastBackup
        ? `原稿已备份为 ${lastBackup.fileName}；最新正文写入 ${chapterMeta?.fileName ?? ''}，旧备份不覆盖`
        : saveStatus === 'dirty'
          ? '有未保存的修改：点击“保存”或按 Ctrl+S 写入原文件，并先把磁盘旧版本备份为 -vN.bak（不会自动保存）'
          : '点击正文直接编辑；不会自动保存，修改后按 Ctrl+S 或点“保存”；可随时用“历史”回退或选择旧版本';

  const finalized = !!chapterMeta?.finalized;
  const finalizedStale = !!chapterMeta?.finalizedStale;
  const finalizeLabel = finalizing
    ? '定稿中…'
    : finalizedStale
      ? '重新定稿'
      : finalized
        ? '已定稿'
        : '定稿';
  const finalizeTitle =
    conflict
      ? '当前章节有外部修改冲突未处理，请先处理后再定稿'
      : finalizedStale
        ? `当前正文与 定稿/${chapterMeta?.fileName ?? ''} 不一致：点击用当前正文替换定稿副本（正文不受影响）`
        : finalized
          ? `已存入 定稿/${chapterMeta?.fileName ?? ''}，与当前正文一致；定稿后正文仍可继续修改，修改后再次点击“定稿”即可替换该副本`
          : `把当前章节复制到 书库/${book.dirName}/定稿/ 文件夹；有未保存的修改会先保存；之后仍可继续修改正文`;

  return (
    <div className="review-app" data-testid="review-app">
      <aside className="side">
        <div className="side-top">
          <button type="button" className="back-btn" onClick={closeBook} aria-label="返回书架">
            <IconBack />
          </button>
          <div className="crumb">
            书架 <span className="crumb-sep">/</span> <b>{book.title}</b>
          </div>
        </div>

        <div className="book-head">
          <div className={`mini-cover cover-c${coverPaletteIndex(book.dirName) + 1}`}>
            <span>{Array.from(book.title).slice(0, 2).join('')}</span>
          </div>
          <div className="book-head-info">
            <h2 title={book.title}>{book.title}</h2>
            <div className="bh-meta">
              <span className={`live-dot${library.watching ? '' : ' off'}`} />
              分章 {bookFormatLabel(book)} · {book.chapterCount} 章 ·{' '}
              {library.watching ? '书库监听中' : '未监听'}
            </div>
          </div>
        </div>

        <div className="progress-card">
          <div className="pc-row">
            <span>审阅进度</span>
            <b>
              {readCount} <small>/ {book.chapterCount} 章</small>
            </b>
          </div>
          <div className="pc-bar">
            <i
              style={{
                width: `${book.chapterCount ? (readCount / book.chapterCount) * 100 : 0}%`,
              }}
            />
          </div>
          <div className="legend">
            <div className="lg lg-read">
              <span className="d" />
              已读 {readCount}
            </div>
            <div className="lg lg-unread">
              <span className="d" />
              未读 {book.chapterCount - readCount}
            </div>
            <div className="lg lg-final">
              <span className="d" />
              定稿 {book.finalizedCount}
            </div>
          </div>
        </div>

        <div className="filters">
          {FILTER_LABELS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`filter${filter === item.key ? ' active' : ''}`}
              data-filter={item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label} <b>{counts[item.key]}</b>
            </button>
          ))}
        </div>

        <div className="chapters-wrap">
          <div className="chapters scroll-thin" ref={listRef} data-testid="chapter-list">
            {visibleChapters.map((item) => {
              const index = chapters.findIndex((chapterItem) => chapterItem.id === item.id);
              const read = !!progress?.read[item.id];
              const active = item.id === activeChapterId;
              const statusText = active
                ? read
                  ? '正在审阅 · 已读'
                  : '正在审阅'
                : read
                  ? '已读'
                  : '未读';
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`ch-item ${read ? 'read' : 'unread'}${active ? ' active' : ''}`}
                  data-testid="chapter-item"
                  data-chapter-id={item.id}
                  data-read={read ? 'true' : 'false'}
                  data-active={active ? 'true' : 'false'}
                  title="左键打开 · 右键切换已读 / 未读"
                  onClick={() => {
                    if (!active || chapterError) void loadChapter(item.id);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    void toggleRead(item.id);
                  }}
                >
                  <span className="ch-num">{String(index + 1).padStart(2, '0')}</span>
                  <span className="ch-body">
                    <span className="ch-title">{item.title}</span>
                    <span className="ch-meta">
                      {formatCount(item.wordCount)} 字
                      {item.finalizedStale ? ' · 定稿后有修改' : ''} · {statusText}
                    </span>
                  </span>
                  <span className="ch-state">
                    {item.finalized && (
                      <span
                        className={`seal${item.finalizedStale ? ' stale' : ''}`}
                        title={
                          item.finalizedStale
                            ? '定稿后有修改：定稿副本落后于当前正文，可按“重新定稿”替换'
                            : '已存入“定稿”文件夹（定稿后正文仍可继续修改）'
                        }
                      >
                        定
                      </span>
                    )}
                    {read ? (
                      <span className="st-dot">
                        <IconCheck />
                      </span>
                    ) : (
                      <span className="st-dot" />
                    )}
                  </span>
                </button>
              );
            })}
            {visibleChapters.length === 0 && (
              <div className="chapters-empty">这个筛选下没有章节</div>
            )}
          </div>
          <div className="list-fade" />
        </div>

        <div className="side-tip">
          <IconInfo />
          滚到章末自动记为已读，也可右键手动切换
        </div>
      </aside>

      <section className="main">
        <header className="topbar">
          <div className="tb-left">
            <div className="tb-title-wrap">
              <div className="tb-eyebrow">
                审阅中 · {book.title} · <b>分章 {bookFormatLabel(book)}</b>
              </div>
              <div className="tb-title" data-testid="chapter-heading">
                {chapterMeta?.title ?? (chapterLoading ? '正在读取…' : '未选择章节')}
                <small data-testid="chapter-pages">
                  {chapterMeta ? `${formatCount(chapterMeta.wordCount)} 字` : ''}
                  {pageMode === 'flow'
                    ? ' · 流式滚动'
                    : pageCount > 0
                      ? ` · 本章共 ${pageCount} 页`
                      : ''}
                </small>
              </div>
            </div>
          </div>

          <div className="tb-right">
            <div className="seg" role="group" aria-label="每屏页数">
              {PAGE_MODES.map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  className={`seg-item${activeModeCount === item.mode ? ' active' : ''}`}
                  data-mode={item.mode}
                  title={`固定为${item.label}`}
                  onClick={() => setPageMode(item.mode as PageMode)}
                >
                  <span className="pg-ico">
                    {Array.from({ length: item.mode }, (_, index) => (
                      <i key={index} />
                    ))}
                  </span>
                  {item.label}
                </button>
              ))}
              <button
                type="button"
                className={`seg-item${pageMode === 'flow' ? ' active' : ''}`}
                data-mode="flow"
                title="流式：像浏览网页一样连续纵向滚动"
                onClick={() => setPageMode('flow')}
              >
                <span className="pg-ico pg-ico-flow">
                  <i />
                  <i />
                  <i />
                </span>
                流式
              </button>
              <button
                type="button"
                className={`auto-flag${pageMode === 'auto' ? ' active' : ''}`}
                data-testid="auto-flag"
                title={
                  pageMode === 'auto'
                    ? '自动：窗口越宽，页数越多（当前自动选择）'
                    : '点击切回自动页数'
                }
                onClick={() => setPageMode('auto')}
              >
                自动
              </button>
            </div>

            <div className="zoom" role="group" aria-label="字号缩放">
              <button
                type="button"
                className="zbtn"
                aria-label="缩小字号"
                data-testid="zoom-out"
                onClick={() => setZoom(zoom - 0.1)}
              >
                A−
              </button>
              <button
                type="button"
                className="z-val"
                title="点击恢复 100%"
                data-testid="zoom-value"
                onClick={() => setZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="zbtn"
                aria-label="放大字号"
                data-testid="zoom-in"
                onClick={() => setZoom(zoom + 0.1)}
              >
                A+
              </button>
            </div>

            <div
              className={`save-state ${saveStatus}`}
              data-testid="save-state"
              data-status={saveStatus}
              title={saveTitle}
            >
              <span className="ss-enc">
                <span className="live-dot" />
                {chapter ? chapter.encoding : '读取中'}
              </span>
              <small data-testid="save-status">{saveLabel}</small>
            </div>

            <button
              type="button"
              className={`btn-save${dirty && !conflict ? ' active' : ''}`}
              data-testid="save-btn"
              disabled={!dirty || saving || !!conflict}
              title={
                conflict
                  ? '磁盘文件有外部修改，请先在冲突提示条处理'
                  : dirty
                    ? '保存正文并把磁盘原稿备份为下一个 .bak（Ctrl+S）'
                    : '没有未保存的修改；修改后点击此按钮或按 Ctrl+S 保存'
              }
              onClick={() => void flushSave({ manual: true })}
            >
              <IconSave />
              保存
            </button>

            <button
              type="button"
              className={`btn-history${versionCount > 0 ? ' has' : ''}`}
              data-testid="history-open"
              title="版本历史：回退一步，或选择任一版本预览并恢复"
              onClick={openHistory}
            >
              <IconHistory />
              历史
              {versionCount > 0 && (
                <span className="ver-badge" data-testid="version-count">
                  {versionCount}
                </span>
              )}
            </button>

            <button
              type="button"
              className={`btn-finalize${finalized && !finalizedStale ? ' is-final' : ''}${
                finalizedStale ? ' is-stale' : ''
              }`}
              data-testid="finalize-btn"
              data-finalized={finalized ? 'true' : 'false'}
              data-stale={finalizedStale ? 'true' : 'false'}
              disabled={!chapterMeta || saving || finalizing}
              title={finalizeTitle}
              onClick={() => void finalizeCurrent()}
            >
              <IconFinalize />
              {finalizeLabel}
            </button>
          </div>
        </header>

        {conflict && (
          <div className="conflict-bar" role="alert" data-testid="conflict-bar">
            <span className="cb-badge">!</span>
            <div className="cb-text">
              <b>磁盘上的文件被外部修改了，而你还有未保存的本地修改</b>
              <span>
                “载入磁盘版本”会放弃本地修改；“保留我的修改并覆盖”会用编辑器正文覆盖磁盘，覆盖前先把磁盘版本备份为下一个 .bak。
              </span>
            </div>
            <div className="cb-actions">
              <button
                type="button"
                className="cb-btn"
                data-testid="conflict-load-disk"
                onClick={() => void resolveConflictLoadDisk()}
              >
                载入磁盘版本
              </button>
              <button
                type="button"
                className="cb-btn primary"
                data-testid="conflict-overwrite"
                onClick={() => void resolveConflictOverwrite()}
              >
                保留我的修改并覆盖
              </button>
            </div>
          </div>
        )}

        {!conflict && pendingLeave && (
          <div
            className="conflict-bar pending-bar"
            role="alertdialog"
            aria-label="未保存修改确认"
            data-testid="pending-leave-bar"
          >
            <span className="cb-badge">!</span>
            <div className="cb-text">
              <b>
                {pendingLeave.kind === 'chapter'
                  ? `当前章节有未保存的修改，确定要切换到《${pendingLeave.chapterTitle}》吗？`
                  : '当前章节有未保存的修改，确定要返回书架吗？'}
              </b>
              <span>
                已取消自动保存：可以先保存并备份原稿，也可以放弃这些修改（磁盘文件与历史备份不受影响），或取消后继续编辑。
              </span>
            </div>
            <div className="cb-actions">
              <button
                type="button"
                className="cb-btn"
                data-testid="pending-cancel"
                onClick={cancelPendingLeave}
              >
                取消
              </button>
              <button
                type="button"
                className="cb-btn"
                data-testid="pending-discard"
                onClick={() => void confirmPendingLeaveDiscard()}
              >
                放弃修改并继续
              </button>
              <button
                type="button"
                className="cb-btn primary"
                data-testid="pending-save"
                onClick={() => void confirmPendingLeaveSave()}
              >
                保存并继续
              </button>
            </div>
          </div>
        )}

        <ChapterStage
          chapter={chapter}
          chapterMeta={chapterMeta}
          chapterIndex={Math.max(0, chapterIndex)}
          bookTitle={book.title}
          loading={chapterLoading}
          error={errorText}
          read={chapterIsRead}
          pageMode={pageMode}
          zoom={zoom}
          docVersion={docEpoch}
          draft={draft}
          conflict={!!conflict}
          onInput={onEditorInput}
          onRetry={handleRetry}
          onBack={closeBook}
          onRead={handleRead}
          onPageCount={setPageCount}
          onLayoutCount={handleStageLayout}
        />

        <footer className="statusbar">
          <div className="sb-left">
            <span className="sb-item sb-hint">
              <b>点击正文直接编辑</b> · <u>不会自动保存</u> · <kbd>Ctrl</kbd>
              <kbd>S</kbd> 或「保存」写入正文并备份原稿
            </span>
            <span className="sb-sep" />
            <span className="sb-item">
              <kbd>←</kbd>
              <kbd>→</kbd> 翻页 / 滚动（编辑时 <kbd>Esc</kbd> 退出）
            </span>
            <span className="sb-sep sb-extra" />
            {lastBackup ? (
              <span
                className="sb-item sb-backup sb-extra"
                data-testid="last-backup"
                title={`原稿已备份为 ${lastBackup.fileName}；旧备份不覆盖`}
              >
                原稿备份 <b>{lastBackup.fileName}</b>
              </span>
            ) : (
              <span className="sb-item sb-extra">每次保存先把原稿备份为 新版本-vN.bak，旧备份不覆盖</span>
            )}
          </div>
          <div className="sb-right">
            <span className="sb-item">
              已读 <b>{readCount}</b> / {book.chapterCount}
            </span>
            <span className="sb-item">
              定稿 <b>{book.finalizedCount}</b> / {book.chapterCount}
            </span>
            <span className="sb-item">
              <span className={`live-dot${library.watching ? '' : ' off'}`} />
              {library.watching ? '书库监听中' : '未监听'}
            </span>
            {chapter && (
              <span className="sb-item sb-time" title="本章最后修改时间">
                {formatClock(chapter.mtimeMs)} 更新
              </span>
            )}
          </div>
        </footer>
      </section>

      {historyOpen && activeBookId && activeChapterId && chapterMeta && (
        <VersionHistory
          bookId={activeBookId}
          chapterId={activeChapterId}
          chapterTitle={chapterMeta.title}
          chapter={chapter}
        />
      )}
    </div>
  );
}
