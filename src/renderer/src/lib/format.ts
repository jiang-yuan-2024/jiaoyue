import type { BookMeta } from '../../../shared/types';

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString('zh-CN');
}

export function formatPercent(part: number, total: number): string {
  if (!total) return '0%';
  return `${Math.round((part / total) * 100)}%`;
}

export function bookFormatLabel(book: BookMeta): string {
  const hasTxt = book.chapters.some((chapter) => chapter.ext === 'txt');
  const hasMd = book.chapters.some((chapter) => chapter.ext === 'md');
  if (hasTxt && hasMd) return 'TXT / MD';
  if (hasMd) return 'MD';
  return 'TXT';
}

export function formatOpenedAt(timestamp: number | null | undefined): string {
  if (!timestamp) return '尚未打开';
  const date = new Date(timestamp);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  if (timestamp >= startOfToday) return `今天 ${time}`;
  if (timestamp >= startOfYesterday) return `昨天 ${time}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function hashString(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function coverPaletteIndex(bookId: string): number {
  return hashString(bookId) % 9;
}

export function coverTitleSizeClass(title: string): string {
  const length = Array.from(title.replace(/\s+/g, '')).length;
  if (length <= 4) return 'len-s';
  if (length <= 7) return 'len-m';
  return 'len-l';
}

export function stripErrorPrefix(message: string): string {
  return message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}
