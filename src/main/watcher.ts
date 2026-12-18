import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';

/**
 * 监听书库目录：
 * - 监听书目录、章节文件，以及 “定稿/” 里的副本变化；
 * - 忽略隐藏文件、备份 (*.bak) 与临时文件；
 * - 220ms 去抖后只回调一次，由上层统一重扫并广播。
 */
export class LibraryWatcher {
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private currentRoot: string | null = null;

  constructor(private readonly onChange: (root: string) => void) {}

  start(root: string): void {
    this.stop();
    this.currentRoot = root;

    const watcher = chokidar.watch(root, {
      ignoreInitial: true,
      depth: 3,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: 220, pollInterval: 50 },
      ignored: (targetPath: string) => {
        const rel = path.relative(root, targetPath);
        if (!rel) return false;
        const parts = rel.split(path.sep);
        if (parts.some((part) => part.startsWith('.') || part.startsWith('~'))) return true;
        const base = parts[parts.length - 1].toLowerCase();
        return base.endsWith('.bak') || base.endsWith('.tmp');
      },
    });

    const schedule = (): void => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.currentRoot) this.onChange(this.currentRoot);
      }, 180);
    };

    watcher.on('all', (event) => {
      if (
        event === 'add' ||
        event === 'change' ||
        event === 'unlink' ||
        event === 'addDir' ||
        event === 'unlinkDir'
      ) {
        schedule();
      }
    });
    watcher.on('ready', () => console.log(`[watcher] ready: ${root}`));
    watcher.on('error', (error) => console.error('[watcher] error:', error));

    this.watcher = watcher;
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      void this.watcher.close().catch(() => undefined);
      this.watcher = null;
    }
    this.currentRoot = null;
  }
}
