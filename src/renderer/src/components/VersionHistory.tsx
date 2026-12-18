import { useEffect, useMemo, useState } from 'react';
import type {
  ChapterContent,
  ChapterVersionContent,
  ChapterVersionsResult,
} from '../../../shared/types';
import { formatClock, formatCount, stripErrorPrefix } from '../lib/format';
import { useApp } from '../store';

interface VersionHistoryProps {
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  chapter: ChapterContent | null;
}

type Selection = number | 'current';

interface PreviewState {
  key: string;
  loading: boolean;
  error: string | null;
  content: string;
  encoding: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function countWords(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

/**
 * 版本历史抽屉：
 * - 列出 “当前磁盘版本” 与全部 “-vN.bak” 备份（版本号倒序）；
 * - 选中任一版本可在右侧预览全文；
 * - 顶部“回退一步”恢复到最近一次操作前的版本；也可点任一版本单独恢复；
 * - 恢复前都会先让主进程把当前磁盘内容备份为新的 .bak，旧备份永不覆盖；
 * - 有未保存修改时先给出确认，确认后才会丢弃草稿。
 */
export function VersionHistory({ bookId, chapterId, chapterTitle, chapter }: VersionHistoryProps) {
  const closeHistory = useApp((state) => state.closeHistory);
  const restoreVersion = useApp((state) => state.restoreVersion);
  const revertDraft = useApp((state) => state.revertDraft);
  const dirty = useApp((state) => state.dirty);
  const saving = useApp((state) => state.saving);
  const lastBackup = useApp((state) => state.lastBackup);

  const [list, setList] = useState<ChapterVersionsResult | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [selected, setSelected] = useState<Selection>(() => 'current');
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewState>({
    key: '',
    loading: false,
    error: null,
    content: '',
    encoding: '',
  });

  const versions = useMemo(() => list?.versions ?? [], [list]);
  const latest = versions[0] ?? null;

  // Escape 关闭抽屉
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeHistory();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeHistory]);

  // 拉取版本列表；首次加载默认选中最新备份（没有备份则选中当前磁盘版本）
  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    setListError(null);
    window.jiaoyue
      .listVersions(bookId, chapterId)
      .then((result) => {
        if (cancelled) return;
        setList(result);
        setSelected(result.versions.length ? result.versions[0].version : 'current');
      })
      .catch((error) => {
        if (cancelled) return;
        setListError(stripErrorPrefix(error instanceof Error ? error.message : String(error)));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterId, reloadTick]);

  // 选中项的正文预览
  useEffect(() => {
    if (selected === 'current') {
      setPreview({
        key: 'current',
        loading: false,
        error: null,
        content: chapter?.content ?? '',
        encoding: chapter?.encoding ?? '',
      });
      return;
    }
    let cancelled = false;
    const key = String(selected);
    setPreview({ key, loading: true, error: null, content: '', encoding: '' });
    window.jiaoyue
      .getVersion(bookId, chapterId, selected)
      .then((result: ChapterVersionContent) => {
        if (cancelled) return;
        setPreview({
          key,
          loading: false,
          error: null,
          content: result.content,
          encoding: result.encoding,
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setPreview({
          key,
          loading: false,
          error: stripErrorPrefix(error instanceof Error ? error.message : String(error)),
          content: '',
          encoding: '',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterId, selected, chapter?.content, chapter?.encoding]);

  const askRestore = (version: number) => {
    setSelected(version);
    setConfirmVersion(version);
  };

  const handleConfirmRestore = async () => {
    if (confirmVersion === null) return;
    const version = confirmVersion;
    const ok = await restoreVersion(version);
    if (!ok) {
      // 失败时保留面板并刷新列表，方便重试
      setConfirmVersion(null);
      setReloadTick((tick) => tick + 1);
    }
  };

  const selectedVersionInfo =
    typeof selected === 'number' ? versions.find((item) => item.version === selected) : null;
  const previewReady = preview.key === String(selected) && !preview.loading;

  return (
    <>
      <div
        className="history-mask"
        data-testid="history-mask"
        onClick={() => closeHistory()}
        aria-hidden="true"
      />
      <aside
        className="history-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="版本历史"
        data-testid="history-panel"
      >
        <header className="hist-head">
          <div className="hist-head-text">
            <div className="hist-eyebrow">版本历史 · 原稿备份</div>
            <h3>{chapterTitle}</h3>
            <p>
              每次保存前把旧正文备份为 <b>-vN.bak</b>；恢复任一版本前，也会先把磁盘上的当前版本再备份一次，旧备份永远不会被覆盖。
            </p>
          </div>
          <button
            type="button"
            className="hist-close"
            data-testid="history-close"
            aria-label="关闭版本历史"
            title="关闭（Esc）"
            onClick={closeHistory}
          >
            ×
          </button>
        </header>

        {dirty && (
          <div className="hist-dirty" data-testid="history-dirty-bar">
            <span>
              当前有<b>未保存的修改</b>
              {selectedVersionInfo ? '，恢复版本会丢弃它们' : ''}
            </span>
            <button
              type="button"
              className="hist-dirty-btn"
              data-testid="revert-draft"
              title="放弃编辑器中的未保存修改，恢复为磁盘当前版本（不产生新备份）"
              onClick={() => void revertDraft()}
            >
              放弃修改，恢复磁盘版本
            </button>
          </div>
        )}

        <div className="hist-quick">
          <button
            type="button"
            className="hist-rollback"
            data-testid="history-rollback"
            disabled={!latest || saving || listLoading}
            title="回退到上一步：恢复最近一次保存或恢复之前的正文（恢复前会先备份当前磁盘版本）"
            onClick={() => latest && askRestore(latest.version)}
          >
            ↶ 回退一步{latest ? `（恢复 v${latest.version}）` : ''}
          </button>
          <span className="hist-quick-hint" data-testid="history-summary">
            {listLoading
              ? '正在读取版本…'
              : listError
                ? `读取失败：${listError}`
                : versions.length
                  ? `共 ${versions.length} 个历史备份${lastBackup ? ` · 最近保存备份 v${lastBackup.version}` : ''}`
                  : '还没有历史备份：第一次保存后原稿会备份为 -v1.bak'}
          </span>
        </div>

        <div className="hist-body">
          <ul className="hist-list scroll-thin" data-testid="history-list">
            <li>
              <button
                type="button"
                className={`hist-item current${selected === 'current' ? ' active' : ''}`}
                data-testid="history-current"
                onClick={() => {
                  setSelected('current');
                  setConfirmVersion(null);
                }}
              >
                <span className="hi-ver">当前</span>
                <span className="hi-main">
                  <b>磁盘当前版本</b>
                  <small>
                    {formatClock(list?.current.mtimeMs ?? chapter?.mtimeMs ?? Date.now())} ·{' '}
                    {list ? formatSize(list.current.size) : '—'} ·{' '}
                    {chapter ? `${formatCount(countWords(chapter.content))} 字` : '—'}
                  </small>
                </span>
              </button>
            </li>
            {versions.map((item) => (
              <li key={item.version}>
                <button
                  type="button"
                  className={`hist-item${selected === item.version ? ' active' : ''}`}
                  data-testid="history-item"
                  data-version={item.version}
                  onClick={() => {
                    setSelected(item.version);
                    setConfirmVersion(null);
                  }}
                >
                  <span className="hi-ver">v{item.version}</span>
                  <span className="hi-main">
                    <b>{item.fileName}</b>
                    <small>
                      {formatClock(item.mtimeMs)} · {formatSize(item.size)}
                    </small>
                  </span>
                </button>
              </li>
            ))}
            {!listLoading && !listError && versions.length === 0 && (
              <li className="hist-empty">暂无历史版本，当前显示的即为首次保存前的磁盘正文</li>
            )}
          </ul>

          <div className="hist-preview" data-testid="history-preview">
            <div className="hist-preview-head">
              {selected === 'current' ? (
                <>
                  <b>当前磁盘版本</b>
                  <span>正在使用 · 编辑器载入的已保存正文</span>
                </>
              ) : (
                <>
                  <b>版本 v{selected}</b>
                  {selectedVersionInfo && (
                    <span>
                      {selectedVersionInfo.fileName} · {formatClock(selectedVersionInfo.mtimeMs)} ·{' '}
                      {formatSize(selectedVersionInfo.size)} ·
                      {previewReady ? ` ${formatCount(countWords(preview.content))} 字` : ''}
                      {previewReady && preview.encoding ? ` · ${preview.encoding}` : ''}
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="hist-preview-body scroll-thin" data-testid="history-preview-body">
              {preview.loading ? (
                <div className="hist-preview-state">
                  <div className="spinner" />
                  <span>正在读取版本预览…</span>
                </div>
              ) : preview.error ? (
                <div className="hist-preview-state error">预览失败：{preview.error}</div>
              ) : (
                <pre className="hist-text">{preview.content || '（空章节）'}</pre>
              )}
            </div>

            {typeof selected === 'number' && (
              <div className="hist-preview-foot">
                {confirmVersion === selected ? (
                  <div className="hist-confirm" data-testid="history-confirm">
                    <div className="hist-confirm-text">
                      <b>确认恢复到版本 v{selected}？</b>
                      <span>
                        {dirty ? '编辑器中未保存的修改会被丢弃。' : ''}
                        恢复前会把磁盘上的当前版本备份为新的 .bak，之后仍可再选回。
                      </span>
                    </div>
                    <div className="hist-confirm-actions">
                      <button
                        type="button"
                        className="hist-btn"
                        data-testid="history-confirm-cancel"
                        onClick={() => setConfirmVersion(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="hist-btn primary"
                        data-testid="history-confirm-ok"
                        disabled={saving}
                        onClick={() => void handleConfirmRestore()}
                      >
                        {saving ? '恢复中…' : `确认恢复 v${selected}`}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="hist-restore-btn"
                    data-testid="history-restore"
                    disabled={saving}
                    onClick={() => setConfirmVersion(selected)}
                  >
                    恢复为版本 v{selected}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
