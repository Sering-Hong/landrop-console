const fs = require('fs');
const path = require('path');

/**
 * 扩展名 -> MIME 映射（只收录与预览/分类相关的常见类型）
 */
const EXT_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.3gp': 'video/3gpp',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
};

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/3gpp': '.3gp',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'application/pdf': '.pdf',
};

function mimeFromExt(fileName) {
  return EXT_MIME[path.extname(String(fileName || '')).toLowerCase()] || null;
}

function extFromMime(mime) {
  return MIME_EXT[String(mime || '').toLowerCase()] || '';
}

function isGenericMime(mime) {
  const m = String(mime || '').toLowerCase().trim();
  return !m || m === 'application/octet-stream' || m === 'binary/octet-stream';
}

/**
 * 读取文件头识别真实类型。安卓相册/第三方选择器经常给出无扩展名的文件名
 * （如 "1000012345"）或空 MIME，仅靠客户端声明会把照片当成普通文件。
 * 返回 { mime, ext } 或 null。
 */
function sniffBuffer(buf) {
  if (!buf || buf.length < 4) return null;
  const b = buf;
  const ascii = (start, end) => b.toString('latin1', start, end);

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return { mime: 'image/png', ext: '.png' };
  if (ascii(0, 4) === 'GIF8') return { mime: 'image/gif', ext: '.gif' };
  if (b.length >= 12 && ascii(0, 4) === 'RIFF') {
    const kind = ascii(8, 12);
    if (kind === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
    if (kind === 'WAVE') return { mime: 'audio/wav', ext: '.wav' };
    if (kind === 'AVI ') return { mime: 'video/x-msvideo', ext: '.avi' };
  }
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12).toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) {
      return { mime: 'image/heic', ext: '.heic' };
    }
    if (['mif1', 'msf1'].includes(brand)) return { mime: 'image/heif', ext: '.heif' };
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', ext: '.avif' };
    if (brand === 'qt  ') return { mime: 'video/quicktime', ext: '.mov' };
    if (brand === 'm4a ' || brand === 'm4b ') return { mime: 'audio/mp4', ext: '.m4a' };
    if (brand.startsWith('3g')) return { mime: 'video/3gpp', ext: '.3gp' };
    return { mime: 'video/mp4', ext: '.mp4' };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return { mime: 'video/webm', ext: '.webm' };
  }
  if (ascii(0, 4) === 'fLaC') return { mime: 'audio/flac', ext: '.flac' };
  if (ascii(0, 4) === 'OggS') return { mime: 'audio/ogg', ext: '.ogg' };
  if (ascii(0, 3) === 'ID3') return { mime: 'audio/mpeg', ext: '.mp3' };
  if (ascii(0, 4) === '%PDF') return { mime: 'application/pdf', ext: '.pdf' };
  if (b[0] === 0x42 && b[1] === 0x4d && b.length >= 6) return { mime: 'image/bmp', ext: '.bmp', weak: true };
  return null;
}

function sniffFile(fullPath) {
  let fd;
  try {
    fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(32);
    const n = fs.readSync(fd, buf, 0, 32, 0);
    return sniffBuffer(buf.subarray(0, n));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

/**
 * 综合客户端声明与文件头，得出最终的 MIME 与文件名。
 * - 文件头能识别出图片/视频/音频时，以文件头为准（浏览器能否预览取决于真实格式）
 * - 文件名缺少扩展名时按真实类型补上，电脑上双击即可打开
 */
function resolveFileType({ fullPath, fileName, declaredMime }) {
  const sniffed = sniffFile(fullPath);
  let mime = isGenericMime(declaredMime) ? null : String(declaredMime).toLowerCase();
  let name = String(fileName || 'file');
  const hasExt = Boolean(path.extname(name));

  if (sniffed && !(sniffed.weak && (hasExt || mime))) {
    const isMedia = /^(image|video|audio)\//.test(sniffed.mime);
    if (!mime || isMedia) {
      mime = sniffed.mime;
    }
    if (!hasExt) {
      name = `${name}${sniffed.ext}`;
    }
  }

  if (!mime) {
    mime = mimeFromExt(name) || 'application/octet-stream';
  } else if (!path.extname(name)) {
    const ext = extFromMime(mime);
    if (ext) name = `${name}${ext}`;
  }
  return { mime, fileName: name, sniffed };
}

module.exports = {
  mimeFromExt,
  extFromMime,
  isGenericMime,
  sniffBuffer,
  sniffFile,
  resolveFileType,
};
