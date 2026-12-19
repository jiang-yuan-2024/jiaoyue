import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type {
  AddLibraryResult,
  BootstrapPayload,
  ChapterContent,
  ChapterVersionContent,
  ChapterVersionsResult,
  FinalizeResult,
  JiaoyueApi,
  LibrarySnapshot,
  PersistedState,
  RemoveBookResult,
  RemoveLibraryRootResult,
  RestoreBookResult,
  RestoreVersionResult,
  SaveChapterResult,
  SetBookTitleResult,
  UiPrefs,
} from '../shared/types';

const api: JiaoyueApi = {
  bootstrap: () => ipcRenderer.invoke(IPC.bootstrap) as Promise<BootstrapPayload>,
  addLibrary: () => ipcRenderer.invoke(IPC.addLibrary) as Promise<AddLibraryResult>,
  removeLibraryRoot: (rootPath: string) =>
    ipcRenderer.invoke(IPC.removeLibraryRoot, rootPath) as Promise<RemoveLibraryRootResult>,
  removeBook: (bookId: string) =>
    ipcRenderer.invoke(IPC.removeBook, bookId) as Promise<RemoveBookResult>,
  restoreBook: (bookPath: string) =>
    ipcRenderer.invoke(IPC.restoreBook, bookPath) as Promise<RestoreBookResult>,
  rescanLibrary: () => ipcRenderer.invoke(IPC.rescanLibrary) as Promise<LibrarySnapshot>,
  getChapter: (bookId: string, chapterId: string) =>
    ipcRenderer.invoke(IPC.getChapter, bookId, chapterId) as Promise<ChapterContent>,
  saveChapter: (bookId, chapterId, content, baseMtimeMs, force) =>
    ipcRenderer.invoke(
      IPC.saveChapter,
      bookId,
      chapterId,
      content,
      baseMtimeMs,
      force,
    ) as Promise<SaveChapterResult>,
  listVersions: (bookId: string, chapterId: string) =>
    ipcRenderer.invoke(IPC.listVersions, bookId, chapterId) as Promise<ChapterVersionsResult>,
  getVersion: (bookId: string, chapterId: string, version: number) =>
    ipcRenderer.invoke(IPC.getVersion, bookId, chapterId, version) as Promise<ChapterVersionContent>,
  restoreVersion: (bookId: string, chapterId: string, version: number) =>
    ipcRenderer.invoke(
      IPC.restoreVersion,
      bookId,
      chapterId,
      version,
    ) as Promise<RestoreVersionResult>,
  finalizeChapter: (bookId: string, chapterId: string) =>
    ipcRenderer.invoke(IPC.finalizeChapter, bookId, chapterId) as Promise<FinalizeResult>,
  setBookTitle: (bookId: string, title: string) =>
    ipcRenderer.invoke(IPC.setBookTitle, bookId, title) as Promise<SetBookTitleResult>,
  setRead: (bookId: string, chapterId: string, read: boolean) =>
    ipcRenderer.invoke(IPC.setRead, bookId, chapterId, read) as Promise<PersistedState>,
  recordPosition: (bookId: string, chapterId: string) =>
    ipcRenderer.invoke(IPC.recordPosition, bookId, chapterId) as Promise<PersistedState>,
  updateUi: (prefs: Partial<UiPrefs>) =>
    ipcRenderer.invoke(IPC.updateUi, prefs) as Promise<PersistedState>,
  onLibraryUpdated: (callback: (library: LibrarySnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, library: LibrarySnapshot) => {
      callback(library);
    };
    ipcRenderer.on(IPC.libraryUpdated, listener);
    return () => {
      ipcRenderer.removeListener(IPC.libraryUpdated, listener);
    };
  },
};

contextBridge.exposeInMainWorld('jiaoyue', api);
