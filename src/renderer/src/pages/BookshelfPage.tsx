import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { BookMeta, BookProgress, LibrarySnapshot } from '../../../shared/types';
import {
  IconClock,
  IconEdit,
  IconFinal,
  IconPlus,
  IconSearch,
  IconSettings,
  IconShelf,
} from '../components/Icons';
import {
  bookFormatLabel,
  coverPaletteIndex,
  coverTitleSizeClass,
  formatCount,
  formatOpenedAt,
} from '../lib/format';
import { bookReadCount, formatDateTime, formatWordCount } from '../lib/progress';
import { useApp, type NavKey } from '../store';

const NAV_ITEMS: { key: NavKey; label: string; icon: typeof IconShelf }[] = [
  { key: 'shelf', label: '书架', icon: IconShelf },
  { key: 'recent', label: '最近审阅', icon: IconClock },
  { key: 'final', label: '定稿归档', icon: IconFinal },
  { key: 'search', label: '全书搜索', icon: IconSearch },
];

const HERO: Record<NavKey, { title: string; sub: string }> = {
  shelf: { title: '书架', sub: '把分章的稿子，一章一章读完、改好、定稿。' },
  recent: { title: '最近审阅', sub: '接着上次停下的地方，继续往下读。' },
  final: { title: '定稿归档', sub: '定稿副本收在每本书的“定稿”文件夹，正文仍可继续修改。' },
  search: { title: '全书搜索', sub: '按书名或章节名查找，命中章节会标在书卡上。' },
};

interface LibraryTotals {
  books: number;
  chapters: number;
  read: number;
  finalized: number;
  stale: number;
}

function computeTotals(library: LibrarySnapshot, persisted: ReturnType<typeof useApp.getState>['persisted']): LibraryTotals {
  const totals: LibraryTotals = { books: library.books.length, chapters: 0, read: 0, finalized: 0, stale: 0 };
  for (const book of library.books) {
    totals.chapters += book.chapterCount;
    totals.finalized += book.finalizedCount;
    totals.read += bookReadCount(book, persisted?.books[book.id]);
    totals.stale += book.chapters.filter((chapter) => chapter.finalizedStale).length;
  }
  return totals;
}

function compareTitle(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

interface CardModel {
  book: BookMeta;
  hits: string[];
}

function BookCard({
  book,
  progress,
  active,
  hits,
  onOpen,
  onRename,
}: {
  book: BookMeta;
  progress: BookProgress | undefined;
  active: boolean;
  hits: string[] | null;
  onOpen: () => void;
  onRename: () => void;
}) {
  const readCount = bookReadCount(book, progress);
  const allRead = book.chapterCount > 0 && readCount === book.chapterCount;
  const percent = book.chapterCount ? (readCount / book.chapterCount) * 100 : 0;
  const status = allRead
    ? { cls: 'chip-green', text: '已读完' }
    : progress?.lastOpenedAt
      ? { cls: 'chip-blue', text: '审阅中' }
      : { cls: 'chip-amber', text: '待开始' };
  const lastTitle = progress?.lastChapterId
    ? book.chapters.find((chapter) => chapter.id === progress.lastChapterId)?.title
    : null;
  const allFinalized = book.chapterCount > 0 && book.finalizedCount === book.chapterCount;
  const cta = allRead
    ? allFinalized
      ? '查看定稿'
      : '再读一遍'
    : allFinalized
      ? '查看定稿'
      : progress?.lastOpenedAt
        ? '继续审阅'
        : '开始审阅';
  const palette = coverPaletteIndex(book.id) + 1;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      className={`book-card${active ? ' active' : ''}`}
      role="button"
      tabIndex={0}
      data-testid="book-card"
      data-book-id={book.id}
      onClick={onOpen}
      onKeyDown={handleKeyDown}
    >
      {active && <div className="pill-now">上次读到 · {lastTitle ?? '刚刚开始'}</div>}
      <div className={`book-cover cover-c${palette}`}>
        <div className={`cover-title ${coverTitleSizeClass(book.title)}`}>{book.title}</div>
        <div className="cover-mark">校阅藏本</div>
        <button
          type="button"
          className="book-rename-btn"
          data-testid="rename-book"
          title={`改书名（当前显示：${book.title}）`}
          aria-label={`修改《${book.title}》的书名`}
          onClick={(event) => {
            event.stopPropagation();
            onRename();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
          }}
        >
          <IconEdit />
        </button>
      </div>
      <div className="book-info">
        <div className="book-toprow">
          <span className={`chip ${status.cls}`}>{status.text}</span>
          <span className="book-last">{formatOpenedAt(progress?.lastOpenedAt ?? null)}</span>
        </div>
        <div className="book-title">{book.title}</div>
        <div className="book-meta">
          分章 {bookFormatLabel(book)} · {book.chapterCount} 章 · {formatWordCount(book.wordCount)}
        </div>
        {book.customTitle && (
          <div className="book-dir" data-testid="book-dir" title="书名来自该目录下的 title.txt">
            目录原名 · {book.id}
          </div>
        )}
        {hits && hits.length > 0 && (
          <div className="book-hits">
            命中：{hits.slice(0, 2).join('、')}
            {hits.length > 2 ? ` 等 ${hits.length} 章` : ''}
          </div>
        )}
        <div className="book-progress">
          <div className="bp-row">
            <span>
              已读 <b>{readCount}</b> / {book.chapterCount} 章
            </span>
            <span>
              定稿 <b>{book.finalizedCount}</b>
            </span>
          </div>
          <div className={`bar${allRead ? ' green' : ''}`}>
            <i style={{ width: `${percent}%` }} />
          </div>
          <div className="bp-legend">
            <span>
              <i className="dot dot-green" />
              已读 {readCount}
            </span>
            <span>
              <i className="dot dot-plain" />
              未读 {book.chapterCount - readCount}
            </span>
            <span>
              <i className="dot dot-red" />
              定稿 {book.finalizedCount}
            </span>
          </div>
        </div>
        <div className="book-cta">
          <span>{cta}</span>
          <span className="arrow">→</span>
        </div>
      </div>
    </div>
  );
}

function SettingsModal() {
  const library = useApp((state) => state.library)!;
  const persisted = useApp((state) => state.persisted);
  const busy = useApp((state) => state.busy);
  const rescan = useApp((state) => state.rescan);
  const chooseLibrary = useApp((state) => state.chooseLibrary);
  const setSettingsOpen = useApp((state) => state.setSettingsOpen);
  const totals = computeTotals(library, persisted);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSettingsOpen]);

  return (
    <div
      className="modal-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setSettingsOpen(false);
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="书库设置">
        <div className="modal-head">
          <div>
            <div className="eyebrow">书库</div>
            <h2>书库与监听</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={() => setSettingsOpen(false)}
            aria-label="关闭设置"
          >
            ×
          </button>
        </div>
        <div className="modal-rows">
          <div className="mrow">
            <span>书库路径</span>
            <code>{library.root}</code>
          </div>
          <div className="mrow">
            <span>连接状态</span>
            <b className={library.exists ? 'ok' : 'warn'}>
              <span className={`live-dot${library.exists && library.watching ? '' : ' off'}`} />
              {!library.exists
                ? '路径不可用'
                : library.watching
                  ? '监听中 · 外部改动自动刷新'
                  : '已连接 · 未监听'}
            </b>
          </div>
          <div className="mrow">
            <span>上次扫描</span>
            <span>{formatDateTime(library.scannedAt)}</span>
          </div>
          <div className="mrow">
            <span>书库构成</span>
            <span>
              {totals.books} 部作品 · {totals.chapters} 章 · 已读 {totals.read} · 已定稿 {totals.finalized}
            </span>
          </div>
        </div>
        <div className="modal-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void rescan()}
            disabled={busy}
          >
            重新扫描
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void chooseLibrary()}
            disabled={busy}
          >
            更换书库文件夹…
          </button>
        </div>
        <p className="modal-note">
          书库规则：每本书一个文件夹，章节为 .txt / .md 文件；“定稿”子文件夹、title.txt 与 *.bak 备份不会当作章节。书名可用书卡上的铅笔按钮修改，新书名保存在书目录的 title.txt 里，不改文件夹名。已读进度保存在本机，不写入小说文件。
        </p>
      </div>
    </div>
  );
}

function RenameModal({ book, onClose }: { book: BookMeta; onClose: () => void }) {
  const renameBook = useApp((state) => state.renameBook);
  const [value, setValue] = useState(book.title);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const trimmed = value.trim();
  const sameAsDir = trimmed === book.id;
  const hint =
    trimmed.length === 0
      ? `留空保存：删除 title.txt，恢复显示目录名「${book.id}」`
      : sameAsDir
        ? book.customTitle
          ? `与目录名相同：保存后会删除 title.txt，恢复显示目录名「${book.id}」`
          : `当前就是目录名；输入新书名再保存，会写入 ${book.id}/title.txt，目录名保持不变`
        : `保存后写入 ${book.id}/title.txt，目录名保持不变`;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const ok = await renameBook(book.id, value);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <div
      className="modal-mask"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="modal rename-modal"
        role="dialog"
        aria-modal="true"
        aria-label="修改书名"
        data-testid="rename-dialog"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="modal-head">
          <div>
            <div className="eyebrow">书名</div>
            <h2>修改书名</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="关闭改书名"
            data-testid="rename-close"
          >
            ×
          </button>
        </div>
        <div className="modal-rows">
          <div className="mrow">
            <span>作品目录</span>
            <code>{book.id}</code>
          </div>
          <div className="mrow rename-row">
            <span>显示书名</span>
            <input
              ref={inputRef}
              type="text"
              className="rename-input"
              data-testid="rename-input"
              value={value}
              maxLength={120}
              placeholder={book.id}
              spellCheck={false}
              autoComplete="off"
              aria-label="新的书名"
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
        </div>
        <p className="rename-hint" data-testid="rename-hint">
          {hint}
        </p>
        <p className="modal-note">
          只改书架上显示的书名，不会重命名文件夹；书名存在该目录下的 <code>title.txt</code>（UTF-8 纯文本，第一行即书名），可随作品一起拷贝。若作品目录本来就叫“正文”，换成真实书名后，其它软件与目录结构都不受影响。
        </p>
        <div className="modal-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={onClose}
            disabled={submitting}
            data-testid="rename-cancel"
          >
            取消
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting}
            data-testid="rename-save"
          >
            {submitting ? '保存中…' : '保存书名'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function BookshelfPage() {
  const library = useApp((state) => state.library)!;
  const persisted = useApp((state) => state.persisted);
  const nav = useApp((state) => state.nav);
  const query = useApp((state) => state.shelfQuery);
  const settingsOpen = useApp((state) => state.settingsOpen);
  const busy = useApp((state) => state.busy);
  const setNav = useApp((state) => state.setNav);
  const setShelfQuery = useApp((state) => state.setShelfQuery);
  const setSettingsOpen = useApp((state) => state.setSettingsOpen);
  const openBook = useApp((state) => state.openBook);
  const chooseLibrary = useApp((state) => state.chooseLibrary);
  const rescan = useApp((state) => state.rescan);
  const searchRef = useRef<HTMLInputElement>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const renameBookMeta = renameTarget
    ? library.books.find((book) => book.id === renameTarget) ?? null
    : null;

  useEffect(() => {
    if (nav === 'search') {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }, [nav]);

  const totals = useMemo(() => computeTotals(library, persisted), [library, persisted]);

  const { cards, hitTotal } = useMemo(() => {
    const q = query.trim().toLowerCase();
    let books = [...library.books];
    if (nav === 'recent') {
      books = books
        .filter((book) => !!persisted?.books[book.id]?.lastOpenedAt)
        .sort(
          (a, b) =>
            (persisted?.books[b.id]?.lastOpenedAt ?? 0) -
            (persisted?.books[a.id]?.lastOpenedAt ?? 0),
        );
    } else if (nav === 'final') {
      books = books
        .filter((book) => book.finalizedCount > 0)
        .sort((a, b) => b.finalizedCount - a.finalizedCount || compareTitle(a.title, b.title));
    } else {
      books.sort((a, b) => compareTitle(a.title, b.title));
    }

    let hits = 0;
    const models: CardModel[] = [];
    for (const book of books) {
      if (q) {
        const titleMatch = book.title.toLowerCase().includes(q);
        const chapterHits = book.chapters
          .filter((chapter) => chapter.title.toLowerCase().includes(q))
          .map((chapter) => chapter.title);
        if (!titleMatch && chapterHits.length === 0) continue;
        hits += chapterHits.length;
        models.push({ book, hits: chapterHits });
      } else {
        models.push({ book, hits: [] });
      }
    }
    return { cards: models, hitTotal: hits };
  }, [library.books, nav, persisted, query]);

  const activeCardId = persisted?.lastBookId ?? null;
  const hero = HERO[nav];
  const trimmedQuery = query.trim();
  const eyebrow =
    nav === 'search' && !trimmedQuery
      ? '全书搜索'
      : nav === 'shelf'
        ? `书房 · ${cards.length} 部作品`
        : `${hero.title} · ${cards.length} 部作品`;
  const sub =
    nav === 'search' && trimmedQuery
      ? `找到 ${cards.length} 部作品、${hitTotal} 个匹配章节。正文全文检索将在后续步骤接入。`
      : hero.sub;

  const libraryOk = library.exists && !library.error;
  const hasAnyBook = library.books.length > 0;
  const emptyKind: 'broken' | 'library-empty' | 'filtered-empty' | 'recent-empty' | null =
    !libraryOk
      ? 'broken'
      : !hasAnyBook
        ? 'library-empty'
        : cards.length === 0
          ? nav === 'recent' && !trimmedQuery
            ? 'recent-empty'
            : 'filtered-empty'
          : null;

  const handleNav = (key: NavKey) => {
    setNav(key);
    if (key === 'search') {
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    }
  };

  return (
    <div className="shelf-app" data-testid="shelf-app">
      <aside className="nav">
        <div className="brand">
          <div className="brand-mark">校</div>
          <div>
            <div className="brand-name">校阅</div>
            <div className="brand-en">JIAOYUE · 小说审阅台</div>
          </div>
        </div>

        <div className="nav-group-label">书房</div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = nav === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`nav-item${active ? ' active' : ''}`}
              data-nav={item.key}
              aria-current={active ? 'page' : undefined}
              onClick={() => handleNav(item.key)}
            >
              <Icon />
              {item.label}
            </button>
          );
        })}

        <div className="nav-spacer" />

        <div className="library-card">
          <div className="lc-top">
            <span className={`live-dot${libraryOk && library.watching ? '' : ' off'}`} />
            {!libraryOk
              ? '书库不可用'
              : library.watching
                ? '书库已连接 · 监听中'
                : '书库已连接'}
          </div>
          <div className="lc-path" title={library.root}>
            {library.root}
          </div>
          <div className="lc-note">
            {libraryOk ? '外部改动会即时同步到页面' : library.error ?? '请重新选择书库文件夹'}
          </div>
          <button
            type="button"
            className="lc-change"
            onClick={() => void chooseLibrary()}
            disabled={busy}
          >
            <span>更换书库…</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>

        <button
          type="button"
          className="nav-item"
          data-testid="open-settings"
          onClick={() => setSettingsOpen(true)}
        >
          <IconSettings />
          设置
        </button>
      </aside>

      <main className="shelf-scroll scroll-thin">
        <div className="shelf-head">
          <div>
            <div className="eyebrow">{eyebrow}</div>
            <h1>{hero.title}</h1>
            <div className="shelf-sub">{sub}</div>
          </div>
          <div className="shelf-actions">
            <div className="search-box">
              <IconSearch />
              <input
                ref={searchRef}
                type="text"
                value={query}
                placeholder="搜索书名或章节名…"
                aria-label="搜索书名或章节名"
                spellCheck={false}
                onChange={(event) => setShelfQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    setShelfQuery('');
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setShelfQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>
            <button
              type="button"
              className="btn-primary"
              onClick={() => void chooseLibrary()}
              disabled={busy}
            >
              <IconPlus />
              添加书库文件夹
            </button>
          </div>
        </div>

        <div className="stats">
          <div className="stat">
            <b>{totals.books}</b>
            <span>部作品</span>
          </div>
          <div className="stat">
            <b>{totals.chapters}</b>
            <span>章</span>
          </div>
          <div className="stat">
            <b>{totals.read}</b>
            <span>已读</span>
            <em>
              {totals.chapters ? Math.round((totals.read / totals.chapters) * 100) : 0}%
            </em>
          </div>
          <div className="stat">
            <b>{totals.finalized}</b>
            <span>已定稿</span>
            <em className="red">
              {totals.chapters ? Math.round((totals.finalized / totals.chapters) * 100) : 0}%
            </em>
          </div>
          <div className="stat">
            <b>{totals.stale}</b>
            <span>定稿后改动</span>
          </div>
        </div>

        {emptyKind ? (
          <div className="shelf-empty" data-testid="shelf-empty">
            <div className="seal-big">校</div>
            {emptyKind === 'broken' && (
              <>
                <h3>书库文件夹不可用</h3>
                <p>{library.error ?? '书库路径不存在或无法访问，请重新选择书库文件夹。'}</p>
                <div className="empty-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void chooseLibrary()}
                    disabled={busy}
                  >
                    选择书库文件夹…
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => void rescan()}
                    disabled={busy}
                  >
                    重新扫描
                  </button>
                </div>
              </>
            )}
            {emptyKind === 'library-empty' && (
              <>
                <h3>书架还是空的</h3>
                <p>
                  把每本书放进一个文件夹，每章存成 .txt 或 .md 文件；也可以直接在当前书库里放分章文件。文件放好后会自动出现在这里。
                </p>
                <div className="empty-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void chooseLibrary()}
                    disabled={busy}
                  >
                    更换书库文件夹…
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => void rescan()}
                    disabled={busy}
                  >
                    重新扫描
                  </button>
                </div>
              </>
            )}
            {emptyKind === 'filtered-empty' && (
              <>
                <h3>没有找到匹配的作品</h3>
                <p>
                  {trimmedQuery
                    ? `没有书名或章节名包含“${trimmedQuery}”的作品。`
                    : '这个分类下暂时没有作品。'}
                </p>
                <div className="empty-actions">
                  {trimmedQuery && (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => {
                        setShelfQuery('');
                        searchRef.current?.focus();
                      }}
                    >
                      清空搜索
                    </button>
                  )}
                  {nav !== 'shelf' && (
                    <button type="button" className="btn-primary" onClick={() => setNav('shelf')}>
                      回到书架
                    </button>
                  )}
                </div>
              </>
            )}
            {emptyKind === 'recent-empty' && (
              <>
                <h3>还没有审阅记录</h3>
                <p>打开任意一本书开始审阅，这里会按最近阅读时间排列。</p>
                <div className="empty-actions">
                  <button type="button" className="btn-primary" onClick={() => setNav('shelf')}>
                    去书架
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="book-grid" data-testid="book-grid">
            {cards.map(({ book, hits }) => (
              <BookCard
                key={book.id}
                book={book}
                progress={persisted?.books[book.id]}
                active={book.id === activeCardId}
                hits={trimmedQuery ? hits : null}
                onOpen={() => openBook(book.id)}
                onRename={() => setRenameTarget(book.id)}
              />
            ))}
          </div>
        )}

        <div className="shelf-foot">
          <div className="foot-left">
            <span className={`live-dot${libraryOk && library.watching ? '' : ' off'}`} />
            {libraryOk && library.watching
              ? '正在监听书库目录 · 新增或修改章节文件后，书架与已打开页面会自动刷新'
              : '书库监听未启动 · 可点击左下角“更换书库”或重新扫描'}
          </div>
          <div className="foot-tip">
            <kbd>点击书本</kbd>
            <span>进入审阅</span>
            <kbd>滚到章末</kbd>
            <span>自动记为已读</span>
          </div>
        </div>
      </main>

      {settingsOpen && <SettingsModal />}
      {renameBookMeta && (
        <RenameModal book={renameBookMeta} onClose={() => setRenameTarget(null)} />
      )}
    </div>
  );
}
