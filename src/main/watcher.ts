import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';

/**
 * 监听多个书库目录：
 * - 监听各书库里的书目录、章节文件，以及 “定稿/” 里的副本变化；
 * - 忽略隐藏文件、备份 (*.bak) 与临时文件；
 * - 任一目录有变动后 180ms 去抖只回调一次，由上层统一重扫全部书库并广播。
 */
export class LibraryWatcher {
  private watchers = new Map<string, FSWatcher>();
  private timer: NodeJS.Timeout | null = null;
  private roots: string[] = [];

  constructor(private readonly onChange: (root: string) => void) {}

  start(roots: string[]): void {
    this.stop();

    const normalized: string[] = [];
    for (const root of roots) {
      if (typeof root !== 'string' || !root.trim()) continue;
      const resolved = path.resolve(root);
      if (!normalized.includes(resolved)) normalized.push(resolved);
    }
    this.roots = normalized;

    for (const root of normalized) {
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

      watcher.on('all', (event) => {
        if (
          event === 'add' ||
          event === 'change' ||
          event === 'unlink' ||
          event === 'addDir' ||
          event === 'unlinkDir'
        ) {
          this.schedule(root);
        }
      });
      watcher.on('ready', () => console.log(`[watcher] ready: ${root}`));
      watcher.on('error', (error) => console.error('[watcher] error:', error));
      this.watchers.set(root, watcher);
    }
  }

  private schedule(root: string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.roots.includes(root)) this.onChange(root);
    }, 180);
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const watcher of this.watchers.values()) {
      void watcher.close().catch(() => undefined);
    }
    this.watchers.clear();
    this.roots = [];
  }
}
