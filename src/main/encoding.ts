import { TextDecoder } from 'node:util';
import iconv from 'iconv-lite';

export type TextEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'gb18030';

export interface DecodedText {
  /** 已统一为 \n 换行的文本 */
  text: string;
  encoding: TextEncoding;
  eol: '\n' | '\r\n' | '\r';
}

export function normalizeNewlines(text: string): { text: string; eol: DecodedText['eol'] } {
  let eol: DecodedText['eol'] = '\n';
  if (text.includes('\r\n')) eol = '\r\n';
  else if (text.includes('\r')) eol = '\r';
  return { text: text.replace(/\r\n?/g, '\n'), eol };
}

/**
 * 读取原始字节并识别编码：BOM > 严格 UTF-8 > GB18030 兜底。
 * 只做显示层解码，不修改文件。
 */
export function decodeTextBuffer(buffer: Buffer): DecodedText {
  let encoding: TextEncoding = 'utf-8';
  let raw: string;

  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    encoding = 'utf-8-bom';
    raw = new TextDecoder('utf-8').decode(buffer.subarray(3));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    encoding = 'utf-16le';
    raw = new TextDecoder('utf-16le').decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    encoding = 'utf-16be';
    raw = new TextDecoder('utf-16be').decode(buffer.subarray(2));
  } else {
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      encoding = 'utf-8';
    } catch {
      try {
        raw = new TextDecoder('gb18030', { fatal: true }).decode(buffer);
        encoding = 'gb18030';
      } catch {
        raw = new TextDecoder('utf-8').decode(buffer);
        encoding = 'utf-8';
      }
    }
  }

  const { text, eol } = normalizeNewlines(raw);
  return { text, encoding, eol };
}

export function encodingLabel(encoding: TextEncoding): string {
  switch (encoding) {
    case 'utf-8':
      return 'UTF-8';
    case 'utf-8-bom':
      return 'UTF-8 BOM';
    case 'utf-16le':
      return 'UTF-16 LE';
    case 'utf-16be':
      return 'UTF-16 BE';
    case 'gb18030':
      return 'GB18030';
  }
}

/**
 * 把编辑后的文本按原文件的编码与换行风格写回字节。
 * 文本统一使用 \n 换行，写出前替换为原文件的 eol；BOM 按原编码补回。
 */
export function encodeTextBuffer(
  text: string,
  encoding: TextEncoding,
  eol: DecodedText['eol'],
): Buffer {
  const eoled = eol === '\n' ? text : text.replace(/\n/g, eol);
  switch (encoding) {
    case 'utf-8':
      return Buffer.from(eoled, 'utf8');
    case 'utf-8-bom':
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(eoled, 'utf8')]);
    case 'utf-16le':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(eoled, 'utf16-le')]);
    case 'utf-16be':
      return Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(eoled, 'utf16-be')]);
    case 'gb18030':
      return iconv.encode(eoled, 'gb18030');
  }
}
