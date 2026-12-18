import type { BookMeta, BookProgress, PersistedState } from '../../../shared/types';
import { formatCount } from './format';

export function bookReadCount(book: BookMeta, progress: BookProgress | null | undefined): number {
  if (!progress) return 0;
  let count = 0;
  for (const chapter of book.chapters) {
    if (progress.read[chapter.id]) count += 1;
  }
  return count;
}

export function isChapterRead(
  persisted: PersistedState | null | undefined,
  bookId: string,
  chapterId: string,
): boolean {
  return !!persisted?.books[bookId]?.read[chapterId];
}

export function formatWordCount(value: number): string {
  if (value >= 10000) {
    const wan = value / 10000;
    return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)} 万字`;
  }
  return `${formatCount(value)} 字`;
}

export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
