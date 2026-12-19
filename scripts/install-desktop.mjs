#!/usr/bin/env node
/**
 * 把 release/ 里最新的 AppImage 安装到 ~/Applications，
 * 并在桌面与应用菜单创建「校阅」快捷方式。
 *
 * 用法：npm run dist && npm run install-desktop
 *
 * 说明：
 * - AppImage（type 2）挂载需要 libfuse.so.2。若系统未安装系统级 libfuse2，
 *   会把用户目录自带的 ~/.local/share/jiaoyue/libfuse2 里的库通过 LD_LIBRARY_PATH
 *   提供给 AppImage runtime；两者都没有时，Exec 回退为 --appimage-extract-and-run。
 * - Exec 前面加 `env -u ELECTRON_RUN_AS_NODE`：避免某个终端环境里预设的
 *   ELECTRON_RUN_AS_NODE=1 让 Electron 退化成普通 Node 进程。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = os.homedir();
const releaseDir = path.join(root, 'release');

function tryRun(cmd, args) {
  try {
    return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function fail(message) {
  console.error(`安装失败：${message}`);
  process.exit(1);
}

// 1. 找到要安装的 AppImage（优先当前版本号，否则取最新的）
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const preferredName = `Jiaoyue-${pkg.version}-x86_64.AppImage`;
const preferredPath = path.join(releaseDir, preferredName);
let appImagePath = null;
if (fs.existsSync(preferredPath)) {
  appImagePath = preferredPath;
} else if (fs.existsSync(releaseDir)) {
  const candidates = fs
    .readdirSync(releaseDir)
    .filter((name) => /^Jiaoyue-.*-x86_64\.AppImage$/.test(name))
    .map((name) => {
      const full = path.join(releaseDir, name);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (candidates.length > 0) appImagePath = candidates[0].full;
}
if (!appImagePath) {
  fail(`未找到 AppImage，请先运行 npm run dist（期望 ${path.relative(root, preferredPath)}）`);
}
const appImageName = path.basename(appImagePath);

// 2. 安装 AppImage 到 ~/Applications
const appsDir = path.join(home, 'Applications');
fs.mkdirSync(appsDir, { recursive: true });
const installedAppImage = path.join(appsDir, appImageName);
// 先复制到同目录临时文件再 rename 原子替换：直接覆盖正在运行的 AppImage 会报 ETXTBSY。
// 已打开的旧实例继续用旧文件，下次从桌面启动即为新版本。
const stagedAppImage = `${installedAppImage}.${process.pid}.tmp`;
fs.copyFileSync(appImagePath, stagedAppImage);
fs.chmodSync(stagedAppImage, 0o755);
try {
  fs.renameSync(stagedAppImage, installedAppImage);
} catch (error) {
  fs.rmSync(stagedAppImage, { force: true });
  throw error;
}

// 3. 安装图标到 hicolor 主题
const iconSrc = path.join(root, 'build', 'icon.png');
if (!fs.existsSync(iconSrc)) fail(`缺少图标 ${path.relative(root, iconSrc)}，请先运行 npm run icon`);
const iconDir = path.join(home, '.local', 'share', 'icons', 'hicolor', '512x512', 'apps');
fs.mkdirSync(iconDir, { recursive: true });
const iconDest = path.join(iconDir, 'jiaoyue.png');
fs.copyFileSync(iconSrc, iconDest);
tryRun('gtk-update-icon-cache', ['-f', '-t', path.join(home, '.local', 'share', 'icons', 'hicolor')]);

// 4. 生成启动命令（AppImage + 兼容无 FUSE 的环境）
const bundledFuseDir = path.join(
  home,
  '.local',
  'share',
  'jiaoyue',
  'libfuse2',
  'usr',
  'lib',
  'x86_64-linux-gnu',
);
const hasBundledFuse = fs.existsSync(path.join(bundledFuseDir, 'libfuse.so.2'));
const systemHasFuse = (tryRun('ldconfig', ['-p']) ?? '').includes('libfuse.so.2');
let envPrefix = '/usr/bin/env -u ELECTRON_RUN_AS_NODE';
let extractArgs = '';
if (hasBundledFuse) {
  envPrefix += ` LD_LIBRARY_PATH=${bundledFuseDir}`;
} else if (!systemHasFuse) {
  extractArgs = ' --appimage-extract-and-run';
}
const execLine = `${envPrefix} ${installedAppImage}${extractArgs} --no-sandbox --ozone-platform=x11 %U`;

// 5. 写入 desktop 文件（应用菜单 + 桌面快捷方式）
const desktopEntry = [
  '[Desktop Entry]',
  'Version=1.0',
  'Type=Application',
  'Name=校阅',
  'Name[en]=Jiaoyue',
  'GenericName=小说审阅台',
  'Comment=本地分章小说审阅台：直接编辑分章 txt / md，保存前自动备份、版本回退、定稿与改书名',
  `Exec=${execLine}`,
  `Icon=${iconDest}`,
  'Terminal=false',
  'Categories=Office;WordProcessor;',
  'Keywords=小说;审阅;校阅;txt;md;',
  'StartupWMClass=jiaoyue',
  'StartupNotify=true',
  '',
].join('\n');

const menuDir = path.join(home, '.local', 'share', 'applications');
fs.mkdirSync(menuDir, { recursive: true });
const menuFile = path.join(menuDir, 'jiaoyue.desktop');
fs.writeFileSync(menuFile, desktopEntry, { mode: 0o755 });
fs.chmodSync(menuFile, 0o755);
tryRun('update-desktop-database', [menuDir]);

const desktopDir = tryRun('xdg-user-dir', ['DESKTOP']) || path.join(home, 'Desktop');
fs.mkdirSync(desktopDir, { recursive: true });
const desktopFile = path.join(desktopDir, '校阅.desktop');
fs.writeFileSync(desktopFile, desktopEntry, { mode: 0o755 });
fs.chmodSync(desktopFile, 0o755);
// GNOME 桌面需要 trusted 标记才允许双击运行（文件系统不支持时忽略）
tryRun('gio', ['set', desktopFile, 'metadata::trusted', 'true']);

console.log('校阅 已安装：');
console.log(`  AppImage   ${installedAppImage}`);
console.log(`  图标       ${iconDest}`);
console.log(`  应用菜单   ${menuFile}`);
console.log(`  桌面快捷   ${desktopFile}`);
console.log(`  启动命令   ${execLine}`);
console.log(`  FUSE 库    ${hasBundledFuse ? `随附 ${bundledFuseDir}` : systemHasFuse ? '系统自带' : '不可用，使用 --appimage-extract-and-run'}`);
