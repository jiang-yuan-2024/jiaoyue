import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  BookMeta,
  ChapterExt,
  ChapterMeta,
  LibraryRootInfo,
  LibrarySnapshot,
  RemovedBook,
} from '../shared/types';
import { decodeTextBuffer } from './encoding';

const CHAPTER_EXTS = new Set<ChapterExt>(['txt', 'md']);
const FINAL_DIR_NAME = '定稿';
/** 书目录里的书名文件：存自定义显示书名，不算章节 */
export const TITLE_FILE_NAME = 'title.txt';
export const MAX_BOOK_TITLE_LENGTH = 120;

/** 规整书名：去掉控制字符、折叠空白、限制长度 */
export function normalizeBookTitle(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  return chars.length > MAX_BOOK_TITLE_LENGTH
    ? chars.slice(0, MAX_BOOK_TITLE_LENGTH).join('').trim()
    : cleaned;
}

/**
 * 读取书目录下 title.txt 的第一行非空文本作为自定义书名。
 * 按与正文相同的编码探测读取（UTF-8 / BOM / GB18030 都能认），文件不存在或为空则返回 null。
 */
export async function readCustomBookTitle(bookDir: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(path.join(bookDir, TITLE_FILE_NAME));
    if (raw.length === 0 || raw.length > 64 * 1024) return null;
    const decoded = decodeTextBuffer(raw);
    const firstLine = decoded.text.split('\n').find((line) => line.trim().length > 0) ?? '';
    const title = normalizeBookTitle(firstLine);
    return title || null;
  } catch {
    return null;
  }
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const FRONT_RE = /^(楔子|序章|序言|引子|前言|序幕)/;
const BACK_RE = /^(尾声|后记|终章|番外|附录|结语)/;

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

/**
 * 书架排序：按加入书架的时间从早到晚。
 * 同一批首次扫描到的作品 addedAt 相同，再按目录创建时间、书名、路径稳定排序。
 */
export function compareBookAddedOrder(a: BookMeta, b: BookMeta): number {
  if (a.addedAt !== b.addedAt) return a.addedAt - b.addedAt;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return naturalCompare(a.title, b.title) || naturalCompare(a.path, b.path);
}

/** 读取作品目录的创建时间（毫秒时间戳）；文件系统取不到 creation time 时退回 ctime，再不行返回 0 */
async function readBookFolderCreatedAt(bookDir: string): Promise<number> {
  try {
    const stat = await fs.stat(bookDir);
    if (Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0) return stat.birthtimeMs;
    if (Number.isFinite(stat.ctimeMs) && stat.ctimeMs > 0) return stat.ctimeMs;
    return 0;
  } catch {
    return 0;
  }
}

/** 解析阿拉伯数字或中文数字（十二、二十三、一百零三、两千…） */
export function parseNumberToken(input: string): number | null {
  const normalized = input.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
  if (!normalized) return null;
  if (/^\d+$/.test(normalized)) return Number.parseInt(normalized, 10);

  let total = 0;
  let section = 0;
  let number = 0;
  let seen = false;

  for (const ch of normalized) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch];
      seen = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
      seen = true;
    } else if (ch === '万') {
      total += (section + number) * 10000;
      section = 0;
      number = 0;
      seen = true;
    } else {
      return null;
    }
  }
  if (!seen) return null;
  return total + section + number;
}

export interface ChapterSortKey {
  group: number;
  ordinal: number | null;
}

export function chapterSortKey(title: string): ChapterSortKey {
  const t = title.trim();
  if (FRONT_RE.test(t)) return { group: 0, ordinal: null };
  if (BACK_RE.test(t)) return { group: 2, ordinal: null };

  const cn = t.match(/^第\s*([0-9０-９零〇一二两三四五六七八九十百千万]+)\s*[章回节卷部篇集]/);
  if (cn) {
    const ordinal = parseNumberToken(cn[1]);
    if (ordinal !== null) return { group: 1, ordinal };
  }
  const leading = t.match(/^(\d+)[\s._、\-—]?/);
  if (leading) return { group: 1, ordinal: Number.parseInt(leading[1], 10) };
  return { group: 1, ordinal: null };
}

export function compareChapterNames(a: string, b: string): number {
  const ka = chapterSortKey(a);
  const kb = chapterSortKey(b);
  if (ka.group !== kb.group) return ka.group - kb.group;
  if (ka.ordinal !== null && kb.ordinal !== null && ka.ordinal !== kb.ordinal) {
    return ka.ordinal - kb.ordinal;
  }
  if (ka.ordinal !== null && kb.ordinal === null) return -1;
  if (ka.ordinal === null && kb.ordinal !== null) return 1;
  return naturalCompare(a, b);
}

function sha1(buffer: Buffer): string {
  return createHash('sha1').update(buffer).digest('hex');
}

/** 全局唯一的书籍 id：目录名@书籍绝对路径哈希（多个书库出现同名目录也不会冲突） */
function makeBookId(dirName: string, bookDir: string): string {
  const hash = createHash('sha1').update(path.resolve(bookDir)).digest('hex').slice(0, 8);
  return `${dirName}@${hash}`;
}

export function countChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || name.startsWith('~') || name.toLowerCase().endsWith('.tmp');
}

async function scanBook(bookDir: string, dirName: string, root: string): Promise<BookMeta | null> {
  let entries;
  try {
    entries = await fs.readdir(bookDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const chapterFiles = entries
    .filter((entry) => {
      if (!entry.isFile() || isIgnoredName(entry.name)) return false;
      // title.txt 专门存放自定义书名，不当作章节
      if (entry.name.toLowerCase() === TITLE_FILE_NAME) return false;
      const ext = path.extname(entry.name).slice(1).toLowerCase() as ChapterExt;
      return CHAPTER_EXTS.has(ext);
    })
    .map((entry) => entry.name);

  if (chapterFiles.length === 0) return null;

  const finalDir = path.join(bookDir, FINAL_DIR_NAME);
  const finalSet = new Set<string>();
  try {
    const finalEntries = await fs.readdir(finalDir, { withFileTypes: true });
    for (const entry of finalEntries) {
      if (entry.isFile()) finalSet.add(entry.name);
    }
  } catch {
    // 还没有 “定稿/” 目录：正常情况
  }

  const chapters: ChapterMeta[] = [];
  for (const fileName of chapterFiles) {
    const fullPath = path.join(bookDir, fileName);
    try {
      const stat = await fs.stat(fullPath);
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) continue;
      const buffer = await fs.readFile(fullPath);
      const decoded = decodeTextBuffer(buffer);
      const ext = path.extname(fileName).slice(1).toLowerCase() as ChapterExt;
      const title = fileName.slice(0, -(ext.length + 1)).trim() || fileName;

      let finalized = false;
      let finalizedStale = false;
      if (finalSet.has(fileName)) {
        try {
          const finalBuffer = await fs.readFile(path.join(finalDir, fileName));
          finalized = true;
          finalizedStale = sha1(finalBuffer) !== sha1(buffer);
        } catch {
          finalized = false;
        }
      }

      chapters.push({
        id: fileName,
        title,
        fileName,
        ext,
        wordCount: countChars(decoded.text),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        finalized,
        finalizedStale,
      });
    } catch {
      // 单个章节读取失败（被占用/刚被删除）时跳过，不影响整本书
    }
  }

  if (chapters.length === 0) return null;

  chapters.sort((a, b) => compareChapterNames(a.title, b.title));
  const wordCount = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
  const updatedAt = chapters.reduce((max, ch) => Math.max(max, ch.mtimeMs), 0);
  const customTitle = await readCustomBookTitle(bookDir);
  const createdAt = await readBookFolderCreatedAt(bookDir);

  return {
    id: makeBookId(dirName, bookDir),
    dirName,
    root,
    title: customTitle ?? dirName,
    customTitle: customTitle !== null,
    path: bookDir,
    chapters,
    chapterCount: chapters.length,
    wordCount,
    finalizedCount: chapters.filter((ch) => ch.finalized).length,
    updatedAt,
    addedAt: createdAt,
    createdAt,
  };
}

export interface LibraryRootScan {
  root: string;
  name: string;
  exists: boolean;
  error?: string;
  books: BookMeta[];
}

/** 扫描单个书库目录（书籍 id 为全局唯一 id，与书库路径绑定） */
export async function scanLibraryRoot(root: string): Promise<LibraryRootScan> {
  const base: LibraryRootScan = {
    root,
    name: path.basename(root) || root,
    exists: false,
    books: [],
  };

  try {
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) {
      return { ...base, error: '书库路径不是文件夹' };
    }
  } catch {
    return { ...base, error: '书库文件夹不存在或无法访问' };
  }

  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const bookDirs = entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !isIgnoredName(entry.name) &&
          entry.name !== FINAL_DIR_NAME &&
          !entry.name.startsWith('.'),
      )
      .map((entry) => entry.name)
      .sort(naturalCompare);

    const books: BookMeta[] = [];
    for (const dirName of bookDirs) {
      const book = await scanBook(path.join(root, dirName), dirName, root);
      if (book) books.push(book);
    }

    // 书库根目录本身就是一本书（直接放着 .txt/.md 章节）时的兜底
    if (books.length === 0) {
      const rootName = path.basename(root) || '书库';
      const selfBook = await scanBook(root, rootName, root);
      if (selfBook) books.push(selfBook);
    }

    books.sort(compareBookAddedOrder);
    return { ...base, exists: true, books };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...base, exists: true, error: `扫描书库失败：${message}` };
  }
}

/** 合并多个书库目录的扫描结果：按绝对路径去重、过滤已移除作品、按加入书架时间先后排序 */
export function mergeRootScans(
  scans: LibraryRootScan[],
  removedBooks: RemovedBook[],
  watchersActive: boolean,
): LibrarySnapshot {
  const roots: LibraryRootInfo[] = scans.map((scan) => ({
    path: scan.root,
    name: scan.name,
    exists: scan.exists,
    error: scan.error,
    bookCount: 0,
    watching: watchersActive && scan.exists && !scan.error,
  }));

  const removedPaths = new Set(removedBooks.map((item) => path.resolve(item.path)));
  const seenPaths = new Set<string>();
  const books: BookMeta[] = [];
  for (const scan of scans) {
    if (!scan.exists) continue;
    for (const book of scan.books) {
      const resolved = path.resolve(book.path);
      if (removedPaths.has(resolved) || seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);
      books.push(book);
    }
  }
  books.sort(compareBookAddedOrder);

  for (const info of roots) {
    const rootPath = path.resolve(info.path);
    info.bookCount = books.filter((book) => path.resolve(book.root) === rootPath).length;
  }

  const usable = roots.filter((info) => info.exists && !info.error);
  return {
    roots,
    root: roots[0]?.path ?? '',
    name: roots[0]?.name ?? '',
    books,
    scannedAt: Date.now(),
    exists: usable.length > 0,
    ...(roots.length > 0 && usable.length === 0
      ? { error: roots.find((info) => info.error)?.error ?? '书库文件夹不可用' }
      : {}),
    watching: roots.some((info) => info.watching),
  };
}
