export interface ChapterHeading {
  kicker: string;
  heading: string;
}

const CHAPTER_TITLE_RE =
  /^第\s*([0-9０-９零〇一二两三四五六七八九十百千万]+)\s*([章回节])\s*[：:·.、\-—\s]*(.*)$/;

/** 把 “第二章 旧钟楼” 拆成刊头 “第二章” 与大标题 “旧钟楼” */
export function parseChapterHeading(title: string, chapterIndex: number): ChapterHeading {
  const trimmed = title.trim();
  const match = trimmed.match(CHAPTER_TITLE_RE);
  if (match) {
    const rest = match[3].trim();
    return {
      kicker: `第${match[1]}${match[2]}`,
      heading: rest || trimmed,
    };
  }
  return {
    kicker: `第 ${chapterIndex + 1} 章`,
    heading: trimmed || '未命名章节',
  };
}

/** 按空行切段，保留原文顺序；纯文本里的单换行也视为分段 */
export function splitParagraphs(content: string): string[] {
  return content
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((line) => line.replace(/[ \t\u3000]+$/g, '').trim())
    .filter((line) => line.length > 0);
}
