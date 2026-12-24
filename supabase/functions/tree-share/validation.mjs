export const FILE_LIMIT = 300 * 1024;
export const BROWSER_LIMIT = 20_000_000;
export const GLOBAL_LIMIT = 900_000_000;
export const MAX_PHOTOS = 25;
export const ALLOWED_THEMES = new Set([
  'pinkGold',
  'auroraIce',
  'classicEmerald',
  'violetNebula',
]);

export const validId = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const validKey = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export const validFileId = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);

const text = (value, max) => String(value || '').slice(0, max);

export async function hash(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function sanitizeManifest(value, shareId) {
  if (
    !validId(shareId) ||
    !value ||
    typeof value !== 'object' ||
    !Array.isArray(value.photos) ||
    value.photos.length > MAX_PHOTOS ||
    !Array.isArray(value.files) ||
    value.files.length > MAX_PHOTOS
  ) {
    throw new Error(`分享照片清单无效或超过 ${MAX_PHOTOS} 张上限`);
  }

  const ids = new Set();
  const used = new Set();
  const aliases = new Map();
  const hashes = new Map();
  let totalBytes = 0;

  const files = value.files
    .map((file) => {
      if (
        !file ||
        !validFileId(file.fileId) ||
        ids.has(file.fileId) ||
        !Number.isInteger(file.bytes) ||
        file.bytes < 1 ||
        file.bytes > FILE_LIMIT ||
        !validKey(file.sha256)
      ) {
        throw new Error('照片清单无效或单张超过 300KB');
      }
      ids.add(file.fileId);
      const previous = hashes.get(file.sha256);
      if (previous) {
        if (previous.bytes !== file.bytes) {
          throw new Error('照片清单相同哈希长度不一致');
        }
        aliases.set(file.fileId, previous.fileId);
        return null;
      }
      const clean = { fileId: file.fileId, bytes: file.bytes, sha256: file.sha256 };
      hashes.set(file.sha256, clean);
      totalBytes += file.bytes;
      return clean;
    })
    .filter(Boolean);

  const photos = value.photos.map((photo) => {
    if (!photo || !validFileId(photo.fileId) || !ids.has(photo.fileId)) {
      throw new Error('照片清单引用无效');
    }
    used.add(photo.fileId);
    return { fileId: aliases.get(photo.fileId) || photo.fileId };
  });

  if (used.size !== ids.size || totalBytes > BROWSER_LIMIT) {
    throw new Error('照片数量、引用或 20MB 容量不符合要求');
  }

  const greeting = text(value.greeting, 60).replace(/\s+/g, ' ').trim() || 'Merry Christmas';
  const rawBlessing = value.blessing && typeof value.blessing === 'object' ? value.blessing : {};
  const blessing = {
    to: text(rawBlessing.to, 40),
    lines: (Array.isArray(rawBlessing.lines) ? rawBlessing.lines : [])
      .slice(0, 12)
      .map((line) => text(line, 80)),
  };
  for (const [key, max] of [['sender', 16], ['fireworkText', 24]]) {
    const value = rawBlessing[key];
    if (typeof value !== 'string') continue;
    const line = Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, max).join('');
    if (line) blessing[key] = line;
  }
  const themeId = ALLOWED_THEMES.has(value.themeId) ? value.themeId : 'pinkGold';

  return {
    version: 1,
    greeting,
    blessing,
    themeId,
    photos,
    files,
    totalBytes,
  };
}

export async function validateJpeg(dataUrl) {
  if (
    typeof dataUrl !== 'string' ||
    dataUrl.length > (FILE_LIMIT * 4) / 3 + 40 ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)
  ) {
    throw new Error('仅支持 300KB 以内的 JPEG 照片');
  }

  let bytes;
  try {
    bytes = Uint8Array.from(atob(dataUrl.slice(23)), (c) => c.charCodeAt(0));
  } catch {
    throw new Error('照片编码无效');
  }

  if (
    bytes.length > FILE_LIMIT ||
    bytes.length < 4 ||
    bytes[0] !== 255 ||
    bytes[1] !== 216 ||
    bytes.at(-2) !== 255 ||
    bytes.at(-1) !== 217
  ) {
    throw new Error('JPEG 照片无效或已截断');
  }

  let offset = 2;
  let frame = 0;
  let scan = false;
  const components = new Map();
  const quantizers = new Set();
  const huffman = new Set();

  while (offset < bytes.length - 2) {
    if (bytes[offset++] !== 255) throw new Error('JPEG 段无效');
    while (offset < bytes.length && bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 217 && offset === bytes.length) break;
    if (marker === 0 || marker === 216 || marker === 217 || marker === undefined) {
      throw new Error('JPEG 段无效');
    }
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (offset + 2 > bytes.length - 2) throw new Error('JPEG 段已截断');
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length - 2) throw new Error('JPEG 段已截断');

    if (marker === 219) {
      let position = offset + 2;
      while (position < offset + length) {
        const table = bytes[position++];
        const precision = table >> 4;
        if (precision > 1 || (table & 15) > 3) throw new Error('JPEG 量化表无效');
        quantizers.add(table & 15);
        position += precision ? 128 : 64;
      }
      if (position !== offset + length) throw new Error('JPEG 量化表已截断');
    }

    if (marker === 196) {
      let position = offset + 2;
      while (position < offset + length) {
        const table = bytes[position++];
        if ((table >> 4) > 1 || (table & 15) > 3 || position + 16 > offset + length) {
          throw new Error('JPEG 编码表无效');
        }
        let symbols = 0;
        let slots = 1;
        for (let i = 0; i < 16; i++) {
          const count = bytes[position++];
          symbols += count;
          slots = slots * 2 - count;
          if (slots < 0) throw new Error('JPEG 编码表无效');
        }
        if (!symbols || symbols > 256 || position + symbols > offset + length) {
          throw new Error('JPEG 编码表已截断');
        }
        position += symbols;
        huffman.add(table);
      }
    }

    if ([192, 193, 194].includes(marker)) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const count = bytes[offset + 7];
      if (frame || bytes[offset + 2] !== 8 || ![1, 3].includes(count) || length !== 8 + 3 * count) {
        throw new Error('JPEG 图像组件无效');
      }
      if (!height || !width || height > 900 || width > 900) {
        throw new Error('照片尺寸需在 900px 以内');
      }
      for (let i = 0; i < count; i++) {
        const start = offset + 8 + i * 3;
        const id = bytes[start];
        const sampling = bytes[start + 1];
        const quantizer = bytes[start + 2];
        if (
          components.has(id) ||
          !(sampling >> 4) ||
          (sampling >> 4) > 4 ||
          !(sampling & 15) ||
          (sampling & 15) > 4 ||
          quantizer > 3
        ) {
          throw new Error('JPEG 图像组件无效');
        }
        components.set(id, quantizer);
      }
      frame = marker;
    }

    if (marker === 218) {
      const count = bytes[offset + 2];
      const seen = new Set();
      if (!frame || !count || count > components.size || length !== 6 + 2 * count) {
        throw new Error('JPEG 扫描段无效');
      }
      const ss = bytes[offset + 3 + count * 2];
      const se = bytes[offset + 4 + count * 2];
      const ah = bytes[offset + 5 + count * 2] >> 4;
      if (ss > se || se > 63) throw new Error('JPEG 扫描段无效');
      const needsDc = frame !== 194 || (ss === 0 && ah === 0);
      const needsAc = frame !== 194 || se > 0;
      for (let i = 0; i < count; i++) {
        const id = bytes[offset + 3 + i * 2];
        const table = bytes[offset + 4 + i * 2];
        const quantizer = components.get(id);
        if (
          quantizer === undefined ||
          !quantizers.has(quantizer) ||
          seen.has(id) ||
          (needsDc && !huffman.has(table >> 4)) ||
          (needsAc && !huffman.has(16 + (table & 15)))
        ) {
          throw new Error('JPEG 扫描组件无效');
        }
        seen.add(id);
      }
      scan = true;
      offset += length;
      while (offset < bytes.length - 2) {
        if (bytes[offset] === 255) {
          let nextIndex = offset + 1;
          while (nextIndex < bytes.length && bytes[nextIndex] === 255) nextIndex++;
          const next = bytes[nextIndex];
          if (next === 0 && nextIndex === offset + 1) {
            offset += 2;
            continue;
          }
          if (next >= 208 && next <= 215) {
            offset = nextIndex + 1;
            continue;
          }
          if (next === 217 && nextIndex === bytes.length - 1) {
            offset = bytes.length - 2;
            break;
          }
          break;
        }
        offset++;
      }
      continue;
    }

    offset += length;
  }

  if (!frame || !scan) throw new Error('JPEG 缺少图像内容');
  for (const quantizer of components.values()) {
    if (!quantizers.has(quantizer)) throw new Error('JPEG 图像组件无效');
  }
  return { bytes, sha256: await hash(bytes) };
}
