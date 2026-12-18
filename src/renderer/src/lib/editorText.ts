/**
 * 审阅编辑器的纯文本 ⇄ DOM 转换。
 *
 * 小说的原始形态是 txt / md 纯文本：段落之间一般是空行，也可能是单换行。
 * 编辑区用 <p> 表示段落，保留每段行首缩进（不额外叠加 2em），写回时按原文风格
 * 用同样的段落分隔符拼回文本，尽量让“只改了几个字”的保存结果不搅动全文排版。
 */

export interface ChapterDocMeta {
  /** 段落之间使用的分隔符（原文件是空行分段还是单换行分段） */
  separator: '\n' | '\n\n';
  /** 原文是否以换行结尾 */
  trailingNewline: boolean;
}

export interface ParsedChapterDoc extends ChapterDocMeta {
  paragraphs: string[];
}

export function hasLeadingIndent(text: string): boolean {
  return /^[ \t\u3000]/.test(text);
}

export function parseChapterContent(content: string): ParsedChapterDoc {
  const normalized = content.replace(/\r\n?/g, '\n');
  const trailingNewline = normalized.endsWith('\n');
  const lines = normalized.split('\n');

  const paragraphs: string[] = [];
  let doubleBreaks = 0;
  let singleBreaks = 0;
  let lastParaLine = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/[ \t]+$/g, '');
    if (line.trim().length === 0) continue;
    if (lastParaLine >= 0) {
      if (index - lastParaLine > 1) doubleBreaks += 1;
      else singleBreaks += 1;
    }
    lastParaLine = index;
    paragraphs.push(line);
  }

  const separator: ChapterDocMeta['separator'] =
    doubleBreaks > 0 && doubleBreaks >= singleBreaks ? '\n\n' : '\n';

  return { paragraphs, separator, trailingNewline };
}

export function serializeChapterDraft(paragraphs: string[], meta: ChapterDocMeta): string {
  const cleaned = paragraphs
    .map((line) => line.replace(/\u00a0/g, ' ').replace(/[ \t]+$/g, ''))
    .filter((line) => line.trim().length > 0);
  if (cleaned.length === 0) return '';
  const joined = cleaned.join(meta.separator);
  return meta.trailingNewline ? `${joined}\n` : joined;
}

export function createParagraphElement(text: string): HTMLParagraphElement {
  const paragraph = document.createElement('p');
  if (hasLeadingIndent(text)) paragraph.className = 'keep-indent';
  paragraph.textContent = text;
  return paragraph;
}

export function createChapterHeaderElement(
  kicker: string,
  heading: string,
  bookLine: string,
): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.className = 'ch-head';
  wrap.setAttribute('contenteditable', 'false');
  wrap.setAttribute('data-nonedit', 'true');

  const kickerEl = document.createElement('div');
  kickerEl.className = 'kicker';
  kickerEl.textContent = kicker;

  const headingEl = document.createElement('h2');
  headingEl.textContent = heading;

  const rule = document.createElement('div');
  rule.className = 'ch-rule';
  const bar = document.createElement('i');
  const book = document.createElement('em');
  book.textContent = bookLine;
  rule.append(bar, book);

  wrap.append(kickerEl, headingEl, rule);
  return wrap;
}

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'SECTION',
  'ARTICLE',
  'UL',
  'OL',
]);

function isNonEditable(element: Element): boolean {
  return (
    element.getAttribute('contenteditable') === 'false' || element.hasAttribute('data-nonedit')
  );
}

function blockText(element: Element): string {
  let out = '';
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.nodeValue ?? '';
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      if (isNonEditable(el)) continue;
      if (el.tagName === 'BR') out += '\n';
      else if (BLOCK_TAGS.has(el.tagName)) out += `\n${blockText(el)}\n`;
      else out += blockText(el);
    }
  }
  return out;
}

/** 从 contenteditable 根节点提取所有非空段落文本（忽略章标题等不可编辑块） */
export function extractParagraphsFromDom(root: HTMLElement): string[] {
  const rawLines: string[] = [];
  let inline = '';

  const flushInline = () => {
    if (inline.length > 0) {
      rawLines.push(...inline.split('\n'));
      inline = '';
    }
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      inline += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (isNonEditable(el)) return;
    if (el.tagName === 'BR') {
      inline += '\n';
      return;
    }
    if (BLOCK_TAGS.has(el.tagName)) {
      flushInline();
      rawLines.push(...blockText(el).split('\n'));
      return;
    }
    for (const child of Array.from(el.childNodes)) visit(child);
  };

  for (const child of Array.from(root.childNodes)) visit(child);
  flushInline();

  return rawLines
    .map((line) => line.replace(/\u00a0/g, ' ').replace(/[ \t]+$/g, ''))
    .filter((line) => line.trim().length > 0);
}

/** 把编辑区内容写回 React 不管理的 DOM；空章节保留一个可落光标的空段落 */
export function fillEditableRoot(root: HTMLElement, paragraphs: string[]): void {
  const fragment = document.createDocumentFragment();
  if (paragraphs.length === 0) {
    const empty = document.createElement('p');
    empty.appendChild(document.createElement('br'));
    fragment.appendChild(empty);
  } else {
    for (const text of paragraphs) fragment.appendChild(createParagraphElement(text));
  }
  root.replaceChildren(fragment);
}
