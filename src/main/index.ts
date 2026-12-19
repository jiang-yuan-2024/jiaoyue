import { BrowserWindow, Menu, app, dialog, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IPC } from '../shared/ipc';
import type { LibrarySnapshot, UiPrefs } from '../shared/types';
import { AppService } from './service';

const USER_DATA_DIR =
  process.env.JIAOYUE_USER_DATA?.trim() || path.join(app.getPath('appData'), 'jiaoyue');
fs.mkdirSync(USER_DATA_DIR, { recursive: true });
app.setPath('userData', USER_DATA_DIR);

if (process.env.JIAOYUE_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}

let mainWindow: BrowserWindow | null = null;
let service: AppService | null = null;

function broadcastLibrary(snapshot: LibrarySnapshot): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.libraryUpdated, snapshot);
    }
  }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1500,
    height: 960,
    minWidth: 1180,
    minHeight: 740,
    show: false,
    title: '校阅',
    backgroundColor: '#f2eee4',
    autoHideMenuBar: true,
    useContentSize: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  const devServerUrl = process.env.JIAOYUE_DEV_SERVER_URL;
  if (devServerUrl) {
    void window.loadURL(devServerUrl);
    if (process.env.JIAOYUE_OPEN_DEVTOOLS === '1') {
      window.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!devServerUrl || !url.startsWith(devServerUrl)) {
      event.preventDefault();
    }
  });

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  return window;
}

function registerIpc(appService: AppService): void {
  ipcMain.handle(IPC.bootstrap, () => appService.getBootstrap());

  ipcMain.handle(IPC.addLibrary, async () => {
    const options: Electron.OpenDialogOptions = {
      title: '添加小说书库文件夹',
      buttonLabel: '添加此文件夹',
      properties: ['openDirectory', 'multiSelections'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true, added: [], skipped: [] };
    }
    return appService.addLibraryRoots(result.filePaths);
  });

  ipcMain.handle(IPC.removeLibraryRoot, (_event, rootPath: unknown) =>
    appService.removeLibraryRoot(rootPath),
  );

  ipcMain.handle(IPC.removeBook, (_event, bookId: unknown) => appService.removeBook(bookId));

  ipcMain.handle(IPC.restoreBook, (_event, bookPath: unknown) =>
    appService.restoreBook(bookPath),
  );

  ipcMain.handle(IPC.rescanLibrary, () => appService.rescan());

  ipcMain.handle(IPC.getChapter, (_event, bookId: unknown, chapterId: unknown) =>
    appService.getChapter(bookId, chapterId),
  );

  ipcMain.handle(
    IPC.saveChapter,
    (
      _event,
      bookId: unknown,
      chapterId: unknown,
      content: unknown,
      baseMtimeMs: unknown,
      force: unknown,
    ) =>
      appService.saveChapter(bookId, chapterId, content, baseMtimeMs, force === true),
  );

  ipcMain.handle(
    IPC.listVersions,
    (_event, bookId: unknown, chapterId: unknown) =>
      appService.listVersions(bookId, chapterId),
  );

  ipcMain.handle(
    IPC.getVersion,
    (_event, bookId: unknown, chapterId: unknown, version: unknown) =>
      appService.getVersion(bookId, chapterId, version),
  );

  ipcMain.handle(
    IPC.restoreVersion,
    (_event, bookId: unknown, chapterId: unknown, version: unknown) =>
      appService.restoreVersion(bookId, chapterId, version),
  );

  ipcMain.handle(
    IPC.finalizeChapter,
    (_event, bookId: unknown, chapterId: unknown) =>
      appService.finalizeChapter(bookId, chapterId),
  );

  ipcMain.handle(
    IPC.setBookTitle,
    (_event, bookId: unknown, title: unknown) => appService.setBookTitle(bookId, title),
  );

  ipcMain.handle(
    IPC.setRead,
    (_event, bookId: unknown, chapterId: unknown, read: unknown) =>
      appService.setRead(bookId, chapterId, read),
  );

  ipcMain.handle(
    IPC.recordPosition,
    (_event, bookId: unknown, chapterId: unknown) =>
      appService.recordPosition(bookId, chapterId),
  );

  ipcMain.handle(IPC.updateUi, (_event, prefs: Partial<UiPrefs> | undefined) =>
    appService.updateUi(prefs ?? {}),
  );
}

async function startApplication(): Promise<void> {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
  }

  const fixtureLibrary = path.resolve(app.getAppPath(), 'fixtures', '书库');
  const appService = new AppService({
    userDataDir: USER_DATA_DIR,
    documentsDir: app.getPath('documents'),
    workspaceLibraryCandidate: fs.existsSync(fixtureLibrary)
      ? fixtureLibrary
      : path.resolve(app.getAppPath(), '..', 'novels'),
    envLibraryRoot: process.env.JIAOYUE_LIBRARY_ROOT,
    appVersion: app.getVersion(),
  });
  service = appService;

  await appService.init();
  appService.onLibraryUpdated(broadcastLibrary);
  registerIpc(appService);

  mainWindow = createWindow();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await startApplication();
    } catch (error) {
      const message = error instanceof Error ? error.stack || error.message : String(error);
      console.error('[startup] failed:', message);
      dialog.showErrorBox('校阅启动失败', message);
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && service) {
      mainWindow = createWindow();
    }
  });

  app.on('before-quit', () => {
    service?.close();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
