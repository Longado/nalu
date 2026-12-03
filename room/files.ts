import { execFile } from 'node:child_process';
import { extname } from 'node:path';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Files live inside the SQLite database on a 30 GB disk that also keeps deploy backups. */
export const MAX_ROOM_FILE_BYTES = 2 * 1024 * 1024 * 1024;
export interface Attachment { name: string; mime: string; size: number }
export interface RoomFile extends Attachment { data: Buffer }
export class FileError extends Error {}

function inspectBounds(name: string, data: Buffer) {
  if (!name || name.length > 180 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new FileError('文件名不正确或太长');
  if (!data.length) throw new FileError('文件是空的');
  if (data.length > MAX_FILE_BYTES) throw new FileError('单个文件不能超过 25 MB');
}

/** File names and bytes are untrusted. Only these passive formats are served or passed to the AI. */
export function inspectFile(name: string, data: Buffer): Attachment {
  inspectBounds(name, data);
  const ext = extname(name).toLowerCase();
  let mime: string;
  if (ext === '.png' && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mime = 'image/png';
  else if (['.jpg', '.jpeg'].includes(ext) && data[0] === 255 && data[1] === 216 && data[2] === 255) mime = 'image/jpeg';
  else if (ext === '.webp' && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  else if (ext === '.pdf' && data.toString('ascii', 0, 5) === '%PDF-') mime = 'application/pdf';
  else if (['.txt', '.md', '.csv', '.json', '.log'].includes(ext)) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      if (text.includes('\0')) throw new Error('binary');
    } catch { throw new FileError('文本文件需要使用 UTF-8 编码'); }
    mime = 'text/plain; charset=utf-8';
  } else throw new FileError('支持 PNG、JPG、WebP、PDF 和 UTF-8 文本（txt、md、csv、json、log）；文件内容需与扩展名一致');
  return { name, mime, size: data.length };
}

/** Shared materials and chat accept any format; formats outside the readable list are kept as download-only bytes. */
export function inspectUpload(name: string, data: Buffer): Attachment {
  const ext = extname(name).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.pdf', '.txt', '.md', '.csv', '.json', '.log'].includes(ext)) return inspectFile(name, data);
  inspectBounds(name, data);
  if (ext === '.gif') {
    if (data.length < 14 || !['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6)) || data.at(-1) !== 0x3b) throw new FileError('GIF 文件内容不正确或不完整');
    return { name, mime: 'image/gif', size: data.length };
  }
  return { name, mime: 'application/octet-stream', size: data.length };
}

let popplerMissingLogged = false;
/** Poppler reads stdin and writes stdout, so uploaded names never become paths or shell commands. */
function poppler(command: string, args: string[], data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { encoding: 'buffer', timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      // A missing PDF reader is the server owner's job to fix: it goes to the log, people just see that the PDF can't be read here.
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT' && !popplerMissingLogged) { popplerMissingLogged = true; console.error(`PDF reading needs Poppler on this server (${command} not found).`); }
      if (error) reject(new FileError((error as NodeJS.ErrnoException).code === 'ENOENT'
        ? '这份 PDF 暂时没法在这里读取，原文件可以下载。'
        : '无法读取这一页：请检查页码、PDF 是否损坏或需要密码。原文件仍可下载。'));
      else resolve(stdout);
    });
    // A rejected PDF can close stdin early; the process callback above owns the useful error.
    child.stdin!.on('error', () => {});
    child.stdin!.end(data);
  });
}

export async function readPdfPage(data: Buffer, page: number): Promise<{ text: string; image: Buffer }> {
  const range = ['-f', String(page), '-l', String(page)];
  const text = await poppler('pdftotext', [...range, '-layout', '-', '-'], data);
  const image = await poppler('pdftoppm', [...range, '-singlefile', '-scale-to', '1600', '-jpeg', '-'], data);
  return { text: text.toString('utf8').trim(), image };
}

export async function previewFile(file: RoomFile, page: number) {
  if (file.mime.startsWith('text/')) {
    const text = file.data.toString('utf8');
    return { kind: 'text', text: text.slice(0, 100000), truncated: text.length > 100000 };
  }
  if (file.mime !== 'application/pdf') throw new FileError('这个文件请直接打开图片或下载原文件。');
  const info = await poppler('pdfinfo', ['-'], file.data);
  const pages = Number(info.toString('utf8').match(/^Pages:\s+(\d+)/m)?.[1]);
  if (!pages) throw new FileError('无法读取 PDF 页数，原文件仍可下载。');
  if (page > pages) throw new FileError(`这份 PDF 共 ${pages} 页。`);
  const result = await readPdfPage(file.data, page);
  return { kind: 'pdf', page, pages, text: result.text, image: `data:image/jpeg;base64,${result.image.toString('base64')}` };
}
