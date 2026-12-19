export type ChapterExt = 'txt' | 'md';
/** 'flow' = 流式连续滚动（类似浏览器看网页）；'auto' = 按窗口宽度自动 1–3 页 */
export type PageMode = 'auto' | 'flow' | 1 | 2 | 3;

export interface ChapterMeta {
  /** 文件名（书内唯一），例如 “第二章 旧钟楼.txt” */
  id: string;
  title: string;
  fileName: string;
  ext: ChapterExt;
  wordCount: number;
  size: number;
  mtimeMs: number;
  /** 书目录下 “定稿/” 中是否存在同名副本 */
  finalized: boolean;
  /** 定稿副本与当前正文内容不一致 */
  finalizedStale: boolean;
}

export interface BookMeta {
  /** 全局唯一 id：目录名@书籍绝对路径哈希（多书库下也不会冲突；改名只改显示书名，不改目录名） */
  id: string;
  /** 书目录名（书库内唯一；改名只改显示书名，不改目录名） */
  dirName: string;
  /** 所属书库目录（绝对路径） */
  root: string;
  /** 显示书名：优先取书目录下 title.txt 的自定义书名，否则为目录名 */
  title: string;
  /** 书目录里存在有效的 title.txt（书名被自定义过） */
  customTitle: boolean;
  path: string;
  chapters: ChapterMeta[];
  chapterCount: number;
  wordCount: number;
  finalizedCount: number;
  updatedAt: number;
  /** 加入书架的时间（首次被扫描到的时间戳，持久化在 state.bookAddedAt；书架按它从早到晚排序） */
  addedAt: number;
  /** 作品目录创建时间（毫秒时间戳；同一批加入时的次级排序依据，取不到为 0） */
  createdAt: number;
}

export interface LibraryRootInfo {
  /** 书库目录绝对路径 */
  path: string;
  name: string;
  exists: boolean;
  error?: string;
  /** 该书库目录下当前显示的作品数（已排除移除项） */
  bookCount: number;
  watching: boolean;
}

export interface LibrarySnapshot {
  /** 全部书库目录（按添加顺序） */
  roots: LibraryRootInfo[];
  /** 第一个书库目录的路径；没有书库目录时为空字符串（兼容旧字段） */
  root: string;
  name: string;
  books: BookMeta[];
  scannedAt: number;
  /** 是否至少有一个可用的书库目录 */
  exists: boolean;
  /** 没有任何可用书库目录时的错误说明 */
  error?: string;
  watching: boolean;
}

export interface BookProgress {
  /** 已读章节 id 集合 */
  read: Record<string, true>;
  lastChapterId: string | null;
  lastOpenedAt: number | null;
}

/** 已从书库移除的作品：只隐藏，不删文件；可在设置里重新加入 */
export interface RemovedBook {
  /** 作品目录绝对路径 */
  path: string;
  /** 移除时的显示书名 */
  title: string;
  /** 当时所属的书库目录绝对路径 */
  root: string;
  removedAt: number;
}

export interface PersistedState {
  version: 1;
  /** 多个书库目录（按添加顺序，去重） */
  libraryRoots: string[];
  /** 是否已经初始化过书库列表（用于区分“首次启动”和“用户移除了全部书库”） */
  librariesInitialized: boolean;
  lastBookId: string | null;
  pageMode: PageMode;
  zoom: number;
  books: Record<string, BookProgress>;
  /** 被用户从书库移除的作品（文件仍在磁盘上） */
  removedBooks: RemovedBook[];
  /** 作品目录绝对路径 → 首次加入书架的时间戳；用于书架按添加时间先后排序（记录后不再变化） */
  bookAddedAt: Record<string, number>;
}

export interface BootstrapPayload {
  library: LibrarySnapshot;
  state: PersistedState;
  appVersion: string;
  watching: boolean;
}

export interface AddLibraryResult {
  canceled: boolean;
  /** 本次新添加的书库目录 */
  added: string[];
  /** 已在书库列表里而跳过的目录 */
  skipped: string[];
  library?: LibrarySnapshot;
  state?: PersistedState;
  watching?: boolean;
  error?: string;
}

export interface RemoveLibraryRootResult {
  ok: boolean;
  removed?: string;
  library?: LibrarySnapshot;
  state?: PersistedState;
  error?: string;
}

export interface RemoveBookResult {
  ok: boolean;
  title?: string;
  path?: string;
  library?: LibrarySnapshot;
  state?: PersistedState;
  error?: string;
}

export interface RestoreBookResult {
  ok: boolean;
  /** 重新加入后是否已在书架上找到该作品 */
  restored?: boolean;
  title?: string;
  path?: string;
  library?: LibrarySnapshot;
  state?: PersistedState;
  error?: string;
}

export interface ChapterContent {
  bookId: string;
  chapterId: string;
  /** 统一为 \n 换行的正文文本 */
  content: string;
  encoding: string;
  eol: '\n' | '\r\n' | '\r';
  mtimeMs: number;
  size: number;
}

export interface BackupInfo {
  /** 例如 “第二章 旧钟楼-v1.bak” */
  fileName: string;
  version: number;
  path: string;
}

export interface SaveChapterResult {
  ok: boolean;
  /** 保存前发现磁盘文件与基准 mtime 不一致（未传 force 时） */
  conflict?: { diskMtimeMs: number; diskSize: number };
  chapter?: ChapterContent;
  backup?: BackupInfo;
  error?: string;
}

/** 某一章的一个历史备份（保存/恢复前留下的 <章名>-vN.bak） */
export interface ChapterVersionInfo {
  version: number;
  fileName: string;
  mtimeMs: number;
  size: number;
}

export interface ChapterVersionsResult {
  /** 当前磁盘上的章节文件 */
  current: { mtimeMs: number; size: number };
  /** 历史备份，按版本号从大到小 */
  versions: ChapterVersionInfo[];
}

export interface ChapterVersionContent {
  version: number;
  content: string;
  encoding: string;
  mtimeMs: number;
  size: number;
}

export interface RestoreVersionResult {
  ok: boolean;
  /** 恢复后的章节内容（用于重载编辑器） */
  chapter?: ChapterContent;
  /** 恢复前对磁盘当前内容的备份；当前内容已与所选版本一致时为空 */
  backup?: BackupInfo;
  restoredVersion?: number;
  /** 磁盘当前内容已经与所选版本字节一致，未做任何改写 */
  unchanged?: boolean;
  error?: string;
}

export interface FinalizeResult {
  ok: boolean;
  /** created = 新建定稿副本；replaced = 替换已有定稿副本；unchanged = 副本已与当前正文一致 */
  action?: 'created' | 'replaced' | 'unchanged';
  /** 副本相对书目录的路径，例如 “定稿/第二章 旧钟楼.txt” */
  fileName?: string;
  error?: string;
}

export interface SetBookTitleResult {
  ok: boolean;
  /** 修改后的显示书名 */
  title?: string;
  /** 是否使用了 title.txt 自定义书名（false = 已恢复为目录名） */
  customTitle?: boolean;
  /** 书名本来就是目标值 / 本来就没有 title.txt，未做任何改动 */
  unchanged?: boolean;
  /** 重扫后的书库快照 */
  library?: LibrarySnapshot;
  error?: string;
}

export interface UiPrefs {
  pageMode: PageMode;
  zoom: number;
}

export interface JiaoyueApi {
  bootstrap(): Promise<BootstrapPayload>;
  /** 打开文件夹选择框，把新目录追加到书库列表（可一次选多个；不清空已有书架） */
  addLibrary(): Promise<AddLibraryResult>;
  removeLibraryRoot(rootPath: string): Promise<RemoveLibraryRootResult>;
  /** 从书库移除作品：只隐藏，不删除文件 */
  removeBook(bookId: string): Promise<RemoveBookResult>;
  restoreBook(bookPath: string): Promise<RestoreBookResult>;
  rescanLibrary(): Promise<LibrarySnapshot>;
  getChapter(bookId: string, chapterId: string): Promise<ChapterContent>;
  saveChapter(
    bookId: string,
    chapterId: string,
    content: string,
    baseMtimeMs: number,
    force: boolean,
  ): Promise<SaveChapterResult>;
  listVersions(bookId: string, chapterId: string): Promise<ChapterVersionsResult>;
  getVersion(bookId: string, chapterId: string, version: number): Promise<ChapterVersionContent>;
  restoreVersion(bookId: string, chapterId: string, version: number): Promise<RestoreVersionResult>;
  finalizeChapter(bookId: string, chapterId: string): Promise<FinalizeResult>;
  /** 修改书名：写入该书目录下的 title.txt（清空则删除 title.txt 恢复目录名） */
  setBookTitle(bookId: string, title: string): Promise<SetBookTitleResult>;
  setRead(bookId: string, chapterId: string, read: boolean): Promise<PersistedState>;
  recordPosition(bookId: string, chapterId: string): Promise<PersistedState>;
  updateUi(prefs: Partial<UiPrefs>): Promise<PersistedState>;
  onLibraryUpdated(callback: (library: LibrarySnapshot) => void): () => void;
}
