import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { ChapterContent, ChapterMeta, PageMode } from '../../../shared/types';
import { parseChapterHeading } from '../lib/chapter';
import { computeFlowLayout, computeLayout, type Layout } from '../lib/layout';
import { formatCount } from '../lib/format';
import {
  createChapterHeaderElement,
  createParagraphElement,
  extractParagraphsFromDom,
  parseChapterContent,
  serializeChapterDraft,
  type ChapterDocMeta,
} from '../lib/editorText';
import { IconChevronLeft, IconChevronRight } from './Icons';

interface ChapterStageProps {
  chapter: ChapterContent | null;
  chapterMeta: ChapterMeta | null;
  chapterIndex: number;
  bookTitle: string;
  loading: boolean;
  error: string | null;
  read: boolean;
  pageMode: PageMode;
  zoom: number;
  docVersion: number;
  draft: string;
  conflict: boolean;
  onInput: (text: string) => void;
  onRetry: () => void;
  onBack: () => void;
  onRead: (chapterId: string) => void;
  onPageCount: (count: number) => void;
  onLayoutCount: (count: number) => void;
}

function pageVars(layout: Layout): CSSProperties {
  return {
    '--page-w': `${layout.pageW}px`,
    '--page-h': `${layout.pageH}px`,
    '--pad-x': `${layout.padX}px`,
    '--pad-top': `${layout.padTop}px`,
    '--footer-h': `${layout.footerH}px`,
    '--prose-size': `${layout.proseSize}px`,
    '--heading-size': `${layout.headingSize}px`,
    '--kicker-size': `${layout.kickerSize}px`,
    '--rule-size': `${layout.ruleSize}px`,
    '--header-gap': `${layout.headerGap}px`,
    '--page-gap': `${layout.gap}px`,
    '--page-radius': `${layout.radius}px`,
  } as CSSProperties;
}

/** 光标所在的多栏列号（0 起）；拿不到光标位置时返回 null */
function getCaretColumn(root: HTMLElement, padX: number, step: number): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return null;
  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
    const rects = range.getClientRects();
    if (rects.length === 0) return null;
    rect = rects[rects.length - 1];
  }
  const rootRect = root.getBoundingClientRect();
  return Math.round((rect.left - rootRect.left - padX) / step);
}

export function ChapterStage({
  chapter,
  chapterMeta,
  chapterIndex,
  bookTitle,
  loading,
  error,
  read,
  pageMode,
  zoom,
  docVersion,
  draft,
  conflict,
  onInput,
  onRetry,
  onBack,
  onRead,
  onPageCount,
  onLayoutCount,
}: ChapterStageProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [avail, setAvail] = useState({ w: 0, h: 0 });
  const [pagedTotal, setPagedTotal] = useState<{ key: string; total: number }>({
    key: '',
    total: 0,
  });
  const [firstPage, setFirstPage] = useState(0);
  const [flowProgress, setFlowProgress] = useState(0);
  const [flowAtEnd, setFlowAtEnd] = useState(false);

  useEffect(() => {
    const element = innerRef.current;
    if (!element) return;
    const update = () => {
      const w = element.clientWidth;
      const h = element.clientHeight;
      setAvail((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const flowMode = pageMode === 'flow';

  const layout = useMemo(
    () =>
      flowMode
        ? computeFlowLayout(avail.w, zoom)
        : computeLayout(avail.w, avail.h, pageMode, zoom),
    [avail.w, avail.h, flowMode, pageMode, zoom],
  );
  const layoutRef = useRef<Layout | null>(layout);
  layoutRef.current = layout;

  const count = flowMode ? 1 : (layout?.count ?? 1);
  const layoutCount = flowMode ? 0 : count;

  useEffect(() => {
    onLayoutCount(layoutCount);
  }, [layoutCount, onLayoutCount]);

  const heading = useMemo(
    () => parseChapterHeading(chapterMeta?.title ?? '', Math.max(0, chapterIndex)),
    [chapterMeta?.title, chapterIndex],
  );
  const extLabel = (chapterMeta?.ext ?? 'txt').toUpperCase();
  const bookLine = `${bookTitle} · ${extLabel}`;
  const chapterKey = chapter?.chapterId ?? null;

  // 段落风格（空行分段 / 单换行分段、是否以换行结尾）取自载入时的原文
  const docMetaRef = useRef<ChapterDocMeta>({ separator: '\n\n', trailingNewline: true });

  /* ---------- 编辑区 DOM：只在切章 / 外部重载 / 切换纸页与流式时按 draft 重建 ---------- */
  useLayoutEffect(() => {
    const root = editorRef.current;
    if (!root || !chapter) return;
    const parsed = parseChapterContent(draftRef.current || chapter.content);
    docMetaRef.current = {
      separator: parsed.separator,
      trailingNewline: parsed.trailingNewline,
    };

    const fragment = document.createDocumentFragment();
    if (!flowMode) {
      fragment.appendChild(createChapterHeaderElement(heading.kicker, heading.heading, bookLine));
    }
    if (parsed.paragraphs.length === 0) {
      const empty = document.createElement('p');
      empty.appendChild(document.createElement('br'));
      fragment.appendChild(empty);
    } else {
      for (const text of parsed.paragraphs) fragment.appendChild(createParagraphElement(text));
    }
    root.replaceChildren(fragment);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docVersion, flowMode, chapterKey, heading.kicker, heading.heading, bookLine]);

  /* ---------- 流式模式：连续纵向滚动，进度与章末状态由滚动位置驱动 ---------- */
  const updateFlowMetrics = useCallback(() => {
    const element = flowRef.current;
    if (!element) return;
    const max = element.scrollHeight - element.clientHeight;
    const top = element.scrollTop;
    const ratio = max <= 2 ? 1 : top / max;
    setFlowProgress(Math.min(100, Math.max(0, Math.round(ratio * 100))));
    setFlowAtEnd(max <= 2 || max - top <= 24);
  }, []);

  /* ---------- 纸页模式：用 CSS 多栏排版，测量最后一栏所在列得到总页数 ---------- */
  const measurePagedTotal = useCallback((): number => {
    const root = editorRef.current;
    const currentLayout = layoutRef.current;
    if (!root || !currentLayout || currentLayout.pageH <= 0) return 1;
    const paragraphs = root.querySelectorAll('p');
    const last = paragraphs[paragraphs.length - 1];
    if (!last) return 1;

    let rect: DOMRect | null = null;
    const range = document.createRange();
    range.selectNodeContents(last);
    const rects = range.getClientRects();
    if (rects.length > 0) rect = rects[rects.length - 1];
    else rect = last.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
      return 1;
    }
    const rootRect = root.getBoundingClientRect();
    const step = currentLayout.pageW + currentLayout.gap;
    if (step <= 0) return 1;
    const column = Math.round((rect.left - rootRect.left - currentLayout.padX) / step);
    return Math.max(1, column + 1);
  }, []);

  const pageKey = `${chapterKey ?? ''}:${docVersion}`;
  const totalPages = flowMode ? 0 : pagedTotal.key === pageKey ? pagedTotal.total : 0;

  useLayoutEffect(() => {
    if (flowMode || !chapter) return;
    const measured = measurePagedTotal();
    setPagedTotal((prev) =>
      prev.key === pageKey && prev.total === measured ? prev : { key: pageKey, total: measured },
    );
  }, [flowMode, chapter, layout, count, pageKey, measurePagedTotal]);

  /* ---------- 输入：提取 DOM 段落 → 拼回纯文本 → 交给 store 自动保存 ---------- */
  const handleInput = useCallback(() => {
    const root = editorRef.current;
    if (!root) return;
    const paragraphs = extractParagraphsFromDom(root);
    const text = serializeChapterDraft(paragraphs, docMetaRef.current);
    onInput(text);

    if (flowMode) {
      requestAnimationFrame(updateFlowMetrics);
      return;
    }

    const currentLayout = layoutRef.current;
    const nextTotal = measurePagedTotal();
    setPagedTotal((prev) =>
      prev.key === pageKey && prev.total === nextTotal ? prev : { key: pageKey, total: nextTotal },
    );

    if (!currentLayout) return;
    const step = currentLayout.pageW + currentLayout.gap;
    const caretColumn = getCaretColumn(root, currentLayout.padX, step);
    if (caretColumn === null) return;
    const maxStart = Math.max(0, Math.ceil(Math.max(nextTotal, 1) / count) * count - count);
    const currentStart = Math.min(firstPage, maxStart);
    if (caretColumn >= currentStart + count) {
      setFirstPage(Math.min(caretColumn, maxStart));
    } else if (caretColumn < currentStart) {
      setFirstPage(Math.max(0, Math.min(caretColumn, maxStart)));
    }
  }, [count, firstPage, flowMode, measurePagedTotal, onInput, pageKey, updateFlowMetrics]);

  const handleEditorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.currentTarget.blur();
    }
  }, []);

  // 粘贴只收纯文本（按行拆成段落），避免把网页样式带进小说正文
  const handlePaste = useCallback((event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    event.preventDefault();
    if (!text) return;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((line, index) => {
      if (index > 0) document.execCommand('insertParagraph', false);
      if (line.length > 0) document.execCommand('insertText', false, line);
    });
  }, []);

  const handleDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
  }, []);

  useEffect(() => {
    setFirstPage(0);
  }, [chapterKey]);

  // 切章或切到流式模式时回到顶部
  useEffect(() => {
    if (!flowMode) return;
    const element = flowRef.current;
    if (element) element.scrollTop = 0;
    setFlowProgress(0);
    setFlowAtEnd(false);
  }, [flowMode, chapterKey]);

  // 内容、字号、栏宽或重建 DOM 后重新计算滚动进度与是否到达章末
  useEffect(() => {
    if (!flowMode) return;
    const raf = requestAnimationFrame(updateFlowMetrics);
    return () => cancelAnimationFrame(raf);
  }, [
    flowMode,
    docVersion,
    chapter?.content,
    chapter?.mtimeMs,
    layout?.proseSize,
    layout?.pageW,
    layout?.pageH,
    avail.h,
    updateFlowMetrics,
  ]);

  const maxStart = Math.max(0, Math.ceil(Math.max(totalPages, 1) / count) * count - count);
  const start = Math.min(firstPage, maxStart);

  useEffect(() => {
    if (firstPage !== start) setFirstPage(start);
  }, [firstPage, start]);

  useEffect(() => {
    onPageCount(flowMode ? 0 : totalPages);
  }, [flowMode, totalPages, onPageCount]);

  const atEnd = totalPages > 0 && start + count >= totalPages;
  const canPrev = start > 0;
  const canNext = start + count < totalPages;

  const goPrev = () => setFirstPage(Math.max(0, start - count));
  const goNext = () => setFirstPage(Math.min(maxStart, start + count));

  // 滚到章末（最后一屏 / 流式滚到底）停留片刻后自动记为已读
  const reachedEnd = flowMode ? flowAtEnd : atEnd;
  useEffect(() => {
    if (!reachedEnd || !chapterKey || read) return;
    const chapterId = chapterKey;
    const timer = setTimeout(() => onRead(chapterId), 420);
    return () => clearTimeout(timer);
  }, [reachedEnd, chapterKey, read, onRead]);

  // 翻页 / 滚动快捷键：← → ↑ ↓ PageUp PageDown 空格 Home End
  // 光标在正文编辑区时不拦截，把方向键留给光标
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (flowMode) {
        const element = flowRef.current;
        if (!element) return;
        const step = Math.max(120, Math.round(element.clientHeight * 0.9));
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'PageUp') {
          event.preventDefault();
          element.scrollBy({ top: -step });
        } else if (
          event.key === 'ArrowRight' ||
          event.key === 'ArrowDown' ||
          event.key === 'PageDown' ||
          event.key === ' '
        ) {
          event.preventDefault();
          element.scrollBy({ top: step });
        } else if (event.key === 'Home') {
          event.preventDefault();
          element.scrollTo({ top: 0 });
        } else if (event.key === 'End') {
          event.preventDefault();
          element.scrollTo({ top: element.scrollHeight });
        }
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        if (canPrev) {
          event.preventDefault();
          goPrev();
        }
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
        if (canNext) {
          event.preventDefault();
          goNext();
        }
      } else if (event.key === 'Home') {
        event.preventDefault();
        setFirstPage(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setFirstPage(maxStart);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canPrev, canNext, start, count, maxStart, flowMode]);

  const vars = layout ? pageVars(layout) : undefined;

  const flowEditorProps = {
    ref: editorRef,
    contentEditable: true,
    suppressContentEditableWarning: true,
    spellCheck: false,
    role: 'textbox' as const,
    'aria-multiline': true,
    'aria-label': '章节正文，可直接编辑',
    onInput: handleInput,
    onKeyDown: handleEditorKeyDown,
    onPaste: handlePaste,
    onDrop: handleDrop,
  };

  return (
    <div className={`stage${flowMode ? ' flow' : ''}${conflict ? ' has-conflict' : ''}`}>
      <div className="stage-inner" ref={innerRef}>
        {chapter && flowMode ? (
          <>
            <div
              className="flow-scroll scroll-thin"
              ref={flowRef}
              data-testid="flow-scroll"
              onScroll={updateFlowMetrics}
            >
              <article className="flow-sheet" style={vars} data-testid="flow-sheet">
                <div className="ch-head">
                  <div className="kicker">{heading.kicker}</div>
                  <h2>{heading.heading}</h2>
                  <div className="ch-rule">
                    <i />
                    <em>{bookLine}</em>
                  </div>
                </div>
                <div className="prose flow-prose editor-surface" data-testid="flow-prose" {...flowEditorProps} />
                <div className="flow-end" data-testid="flow-end">
                  <i />
                  <span>
                    本章结束
                    {chapterMeta ? ` · 共 ${formatCount(chapterMeta.wordCount)} 字` : ''}
                  </span>
                  <i />
                </div>
              </article>
            </div>
            <div className="flow-pill" data-testid="flow-progress" title="流式阅读进度">
              <span>流式</span>
              <i>
                <b style={{ width: `${flowProgress}%` }} />
              </i>
              <em>{flowProgress}%</em>
            </div>
          </>
        ) : chapter && layout ? (
          <>
            <div
              className="pages-frame"
              style={{
                width: `${count * layout.pageW + (count - 1) * layout.gap}px`,
                height: `${layout.pageH}px`,
              }}
            >
              <div
                className="pages editor-pages"
                style={{
                  ...vars,
                  width: `${count * layout.pageW + (count - 1) * layout.gap}px`,
                  height: `${layout.pageH}px`,
                }}
                data-testid="pages"
              >
              {Array.from({ length: count }, (_, offset) => {
                const pageIndex = start + offset;
                const blank = pageIndex >= totalPages;
                return (
                  <article
                    key={`slot-${offset}`}
                    className={`page${blank ? ' blank' : ''}`}
                    data-testid={blank ? 'blank-page' : 'page'}
                    data-page-index={pageIndex}
                    aria-hidden={blank || undefined}
                    style={{
                      left: `${offset * (layout.pageW + layout.gap)}px`,
                      width: `${layout.pageW}px`,
                      height: `${layout.pageH}px`,
                    }}
                  >
                    {!blank && (
                      <div className="page-footer">
                        <span>
                          {bookTitle} · {chapterMeta?.title ?? ''}
                        </span>
                        <span className="pf-mid">·</span>
                        <span>
                          第 {pageIndex + 1} / {totalPages} 页
                        </span>
                      </div>
                    )}
                  </article>
                );
              })}

                {/* 纸页正文：一个可编辑的多栏文本流，按当前起始页整体左移 */}
                <div
                  className="prose editor-flow editor-surface"
                  data-testid="editor-flow"
                  {...flowEditorProps}
                  style={{
                    width: `${count * layout.pageW + (count - 1) * layout.gap}px`,
                    height: `${layout.pageH - layout.footerH}px`,
                    padding: `${layout.padTop}px ${layout.padX}px ${layout.padBottom}px`,
                    columnWidth: `${Math.max(80, layout.pageW - layout.padX * 2)}px`,
                    columnGap: `${layout.padX * 2 + layout.gap}px`,
                    transform: `translateX(-${start * (layout.pageW + layout.gap)}px)`,
                  }}
                />
              </div>
            </div>

            {totalPages > count && (
              <>
                <button
                  type="button"
                  className="page-nav prev"
                  onClick={goPrev}
                  disabled={!canPrev}
                  aria-label="上一页"
                  title="上一页（←）"
                >
                  <IconChevronLeft />
                </button>
                <button
                  type="button"
                  className="page-nav next"
                  onClick={goNext}
                  disabled={!canNext}
                  aria-label="下一页"
                  title="下一页（→）"
                >
                  <IconChevronRight />
                </button>
              </>
            )}
          </>
        ) : error ? (
          <div className="stage-note" role="alert" data-testid="chapter-error">
            <div className="note-icon">!</div>
            <h3>这一章没能打开</h3>
            <p>{error}</p>
            <div className="note-actions">
              <button type="button" className="btn-ghost" onClick={onRetry}>
                重试
              </button>
              <button type="button" className="btn-ghost" onClick={onBack}>
                返回书架
              </button>
            </div>
          </div>
        ) : (
          <div className="stage-note" role="status" data-testid="chapter-loading">
            <div className="spinner" />
            <h3>{loading ? '正在读取章节…' : '请选择章节'}</h3>
            {chapterMeta && <p>{chapterMeta.title}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
