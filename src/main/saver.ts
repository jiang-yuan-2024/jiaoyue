import fsp from 'node:fs/promises';
import path from 'node:path';
import type { BackupInfo } from '../shared/types';
import { decodeTextBuffer, encodeTextBuffer, encodingLabel, type DecodedText } from './encoding';

export type SaveFileResult =
  | {
      ok: true;
      content: string;
      encoding: string;
      eol: DecodedText['eol'];
      mtimeMs: number;
      size: number;
      backup: BackupInfo;
    }
  | { ok: false; conflict: { diskMtimeMs: number; diskSize: number } };

const MAX_SAVE_BYTES = 32 * 1024 * 1024;

function normalizeContent(content: string): string {
  return content.replace(/\r\n?/g, '\n');
}

export interface BackupEntry extends BackupInfo {
  mtimeMs: number;
  size: number;
}

/** 还原版本的结果：raw 为所选备份的原始字节 */
export type RestoreBackupResult =
  | {
      ok: true;
      version: number;
      raw: Buffer;
      /** 恢复前对磁盘当前内容的备份；当前内容已与所选版本一致时为 null */
      backup: BackupInfo | null;
      unchanged: boolean;
      mtimeMs: number;
      size: number;
    }
  | { ok: false; error: string };

function baseNameOf(fileName: string): string {
  const ext = path.extname(fileName);
  return ext ? fileName.slice(0, -ext.length) : fileName;
}

/** 扫描某章的全部 “<章名>-vN.bak”，按版本号从大到小 */
export async function findBackups(dir: string, fileName: string): Promise<BackupEntry[]> {
  const base = baseNameOf(fileName);
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const found: BackupEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(/^(.+)-v(\d+)\.bak$/i);
    if (!match || match[1] !== base) continue;
    const version = Number.parseInt(match[2], 10);
    if (!Number.isFinite(version) || version <= 0) continue;
    const backupPath = path.join(dir, entry.name);
    try {
      const stat = await fsp.stat(backupPath);
      if (!stat.isFile()) continue;
      found.push({
        fileName: entry.name,
        version,
        path: backupPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    } catch {
      // 备份可能刚被删除，跳过
    }
  }
  found.sort((a, b) => b.version - a.version);
  return found;
}

/**
 * 备份当前磁盘版本：
 * 扫描同目录 “<原名>-vN.bak”，取最大版本号 + 1，写入原始字节（不改编码、不改换行）。
 * 旧备份永不覆盖（wx 独占创建，冲突时顺延版本号）。
 */
export async function createBackup(
  dir: string,
  fileName: string,
  rawBuffer: Buffer,
): Promise<BackupInfo> {
  const base = baseNameOf(fileName);
  const existing = await findBackups(dir, fileName);
  const max = existing[0]?.version ?? 0;

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const version = max + 1 + attempt;
    const name = `${base}-v${version}.bak`;
    const backupPath = path.join(dir, name);
    try {
      await fsp.writeFile(backupPath, rawBuffer, { flag: 'wx' });
      return { fileName: name, version, path: backupPath };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('无法生成新的备份文件名');
}

/**
 * 保存章节：
 * 1. 读磁盘原文件：确认 mtime 与基准一致（force 时跳过）并识别原编码 / 换行；
 * 2. 先把磁盘原字节备份为下一个 “-vN.bak”；
 * 3. 把新正文按原编码写出到临时文件，再原子替换目标文件。
 */
export async function saveChapterFile(
  targetPath: string,
  content: string,
  options: { baseMtimeMs: number | null; force: boolean },
): Promise<SaveFileResult> {
  if (typeof content !== 'string') throw new Error('正文内容无效');
  const normalized = normalizeContent(content);
  if (Buffer.byteLength(normalized, 'utf8') > MAX_SAVE_BYTES) {
    throw new Error('章节正文过大，已拒绝保存');
  }

  const dir = path.dirname(targetPath);
  const fileName = path.basename(targetPath);

  let diskBuffer: Buffer;
  let stat: Awaited<ReturnType<typeof fsp.stat>>;
  try {
    stat = await fsp.stat(targetPath);
    if (!stat.isFile()) throw new Error('章节路径不是文件');
    diskBuffer = await fsp.readFile(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error('章节文件不存在，可能已被移动或删除');
    }
    throw error;
  }

  if (!options.force) {
    if (typeof options.baseMtimeMs !== 'number' || options.baseMtimeMs !== stat.mtimeMs) {
      return { ok: false, conflict: { diskMtimeMs: stat.mtimeMs, diskSize: stat.size } };
    }
  }

  const decoded = decodeTextBuffer(diskBuffer);
  const backup = await createBackup(dir, fileName, diskBuffer);
  const output = encodeTextBuffer(normalized, decoded.encoding, decoded.eol);

  const tempPath = path.join(dir, `.${fileName}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tempPath, output, { mode: stat.mode & 0o777 });
    await fsp.rename(tempPath, targetPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }

  const newStat = await fsp.stat(targetPath);
  return {
    ok: true,
    content: normalized,
    encoding: encodingLabel(decoded.encoding),
    eol: decoded.eol,
    mtimeMs: newStat.mtimeMs,
    size: newStat.size,
    backup,
  };
}

/** 定稿副本文件名与“定稿”文件夹名 */
const FINAL_DIR_NAME = '定稿';

export type FinalizeFileResult =
  | {
      ok: true;
      action: 'created' | 'replaced' | 'unchanged';
      /** 相对书目录的副本路径，例如 “定稿/第二章 旧钟楼.txt” */
      relativePath: string;
    }
  | { ok: false; error: string };

/**
 * 定稿：把当前章节文件的原始字节复制到 书目录/定稿/<原文件名>。
 * - “定稿/” 不存在时自动创建；
 * - 已有同名副本且字节完全一致 → unchanged（不重复写入）；
 * - 已有同名副本但与当前正文不同 → 先写临时文件，再原子替换为当前正文（replaced）；
 * - 只读取章节文件，不会改动正文本身，也不会产生 .bak 备份。
 */
export async function finalizeChapterFile(
  bookDir: string,
  fileName: string,
): Promise<FinalizeFileResult> {
  const sourcePath = path.join(bookDir, fileName);
  const finalDir = path.join(bookDir, FINAL_DIR_NAME);
  const destPath = path.join(finalDir, fileName);
  const relativePath = `${FINAL_DIR_NAME}/${fileName}`;

  let raw: Buffer;
  try {
    const stat = await fsp.stat(sourcePath);
    if (!stat.isFile()) throw new Error('章节路径不是文件');
    raw = await fsp.readFile(sourcePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error('章节文件不存在，可能已被移动或删除');
    }
    throw error;
  }

  let existing: Buffer | null = null;
  try {
    const stat = await fsp.stat(finalDir);
    if (!stat.isDirectory()) {
      return { ok: false, error: '书目录下的“定稿”不是文件夹，无法写入定稿副本' };
    }
    existing = await fsp.readFile(destPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      existing = null;
    } else if (code === 'EISDIR') {
      return { ok: false, error: `“${relativePath}” 位置已存在同名文件夹，无法定稿` };
    } else {
      throw error;
    }
  }

  if (existing && Buffer.compare(existing, raw) === 0) {
    return { ok: true, action: 'unchanged', relativePath };
  }

  await fsp.mkdir(finalDir, { recursive: true });
  const tempPath = path.join(finalDir, `.${fileName}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tempPath, raw);
    await fsp.rename(tempPath, destPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return { ok: true, action: existing ? 'replaced' : 'created', relativePath };
}

/**
 * 恢复历史版本：
 * 1. 读取磁盘当前字节与所选 “-vN.bak” 原始字节；
 * 2. 若两者字节一致则不改写（unchanged）；
 * 3. 否则先把磁盘当前内容备份为下一个 “-vM.bak”（旧备份永不覆盖），
 *    再把所选版本的原始字节写临时文件并原子替换目标文件。
 * 所选备份文件本身始终保持不变，可反复恢复。
 */
export async function restoreBackupFile(
  targetPath: string,
  version: number,
): Promise<RestoreBackupResult> {
  if (!Number.isInteger(version) || version <= 0) {
    throw new Error('版本号无效');
  }
  const dir = path.dirname(targetPath);
  const fileName = path.basename(targetPath);

  const backups = await findBackups(dir, fileName);
  const chosen = backups.find((item) => item.version === version);
  if (!chosen) {
    throw new Error(`找不到版本 v${version} 的备份文件（可能已被删除）`);
  }

  let stat: Awaited<ReturnType<typeof fsp.stat>>;
  let currentRaw: Buffer;
  try {
    stat = await fsp.stat(targetPath);
    if (!stat.isFile()) throw new Error('章节路径不是文件');
    currentRaw = await fsp.readFile(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error('章节文件不存在，可能已被移动或删除');
    }
    throw error;
  }

  const targetRaw = await fsp.readFile(chosen.path);
  if (Buffer.compare(targetRaw, currentRaw) === 0) {
    return {
      ok: true,
      version,
      raw: targetRaw,
      backup: null,
      unchanged: true,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  }

  const backup = await createBackup(dir, fileName, currentRaw);
  const tempPath = path.join(dir, `.${fileName}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tempPath, targetRaw, { mode: stat.mode & 0o777 });
    await fsp.rename(tempPath, targetPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
  const newStat = await fsp.stat(targetPath);
  return {
    ok: true,
    version,
    raw: targetRaw,
    backup,
    unchanged: false,
    mtimeMs: newStat.mtimeMs,
    size: newStat.size,
  };
}
