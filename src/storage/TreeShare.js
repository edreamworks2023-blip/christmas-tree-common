import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../config/supabase.js';
import { normalizeImageFile } from './PhotoStore.js';

export const MAX_SHARE_PHOTOS = 25;
const IDENTITY_KEY = 'galaxy_tree_share_identity';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key = /^[a-f0-9]{64}$/;
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotr = (n, x) => (x >>> n) | (x << (32 - n));

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    return globalThis.crypto.getRandomValues(bytes);
  }
  for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

const secret = () => hex(randomBytes(32));

function randomUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const raw = hex(bytes);
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

function sha256Fallback(bytes) {
  const length = bytes.length;
  const paddedLength = Math.ceil((length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

const digest = async (bytes) => (
  typeof globalThis.crypto?.subtle?.digest === 'function'
    ? hex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)))
    : sha256Fallback(bytes)
);

function stored(storage, name) {
  try {
    return JSON.parse(storage.getItem(name));
  } catch {
    return null;
  }
}

function save(storage, name, value) {
  try {
    storage.setItem(name, JSON.stringify(value));
  } catch {
    throw new Error('浏览器无法保存分享凭证，请允许使用本地存储后重试');
  }
}

export function treeShareIdentity(storage = localStorage) {
  const value = stored(storage, IDENTITY_KEY);
  return uuid.test(value?.browserId) && key.test(value?.browserKey) ? value : null;
}

export async function requestTreeShare(input) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(SUPABASE_URL + '/functions/v1/tree-share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ protocolVersion: 1, ...input }),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '分享服务暂时不可用，请稍后重试');
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('分享请求超时，请重试');
    if (error instanceof TypeError) throw new Error('无法连接分享服务，请检查网络后重试');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function treeShareUrl(shareId, address = location.href) {
  const url = new URL(address);
  url.search = '';
  url.hash = '';
  if (shareId) url.searchParams.set('s', shareId);
  return url.href;
}

export async function readTreeShare(shareId, { request = requestTreeShare } = {}) {
  if (!uuid.test(shareId)) throw new Error('分享链接无效，请扫描完整的二维码');
  const { snapshot } = await request({ action: 'read', shareId });
  if (!Array.isArray(snapshot?.photos) || snapshot.photos.some((photo) => !photo.url)) {
    throw new Error('这份分享的照片暂时无法读取');
  }
  return snapshot;
}

async function compressTreePhoto(url) {
  const source = await (await fetch(url)).blob();
  const { dataUrl } = await normalizeImageFile(source, {
    maxSide: 900, quality: 0.7, maxBytes: 300 * 1024,
  });
  return dataUrl;
}

export async function createTreeShare({ greeting, blessing, themeId, photos = [] }, {
  storage = localStorage,
  compress = compressTreePhoto,
  request = requestTreeShare,
  onProgress = () => {},
} = {}) {
  if (!Array.isArray(photos) || photos.length > MAX_SHARE_PHOTOS) {
    throw new Error(`最多选择 ${MAX_SHARE_PHOTOS} 张照片`);
  }
  const manifest = { greeting, blessing, themeId, photos: [], files: [] };
  const images = new Map();
  for (const [index, url] of photos.entries()) {
    onProgress('正在整理照片 ' + (index + 1) + ' / ' + photos.length + '…');
    const dataUrl = await compress(url);
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    const sha256 = await digest(bytes);
    let image = images.get(sha256);
    if (!image) {
      const file = { fileId: 'photo-' + (images.size + 1), bytes: bytes.length, sha256 };
      image = { file, dataUrl };
      images.set(sha256, image);
      manifest.files.push(file);
    }
    manifest.photos.push({ fileId: image.file.fileId });
  }

  let identity = treeShareIdentity(storage);
  if (!identity) {
    identity = { browserId: randomUuid(), browserKey: secret() };
    save(storage, IDENTITY_KEY, identity);
  }
  const manifestHash = await digest(new TextEncoder().encode(JSON.stringify(manifest)));
  const draftKey = 'galaxy_tree_share_pending:' + identity.browserId + ':' + manifestHash;
  let draft = stored(storage, draftKey);
  if (!uuid.test(draft?.shareId) || !key.test(draft?.managementKey)) {
    draft = { shareId: randomUuid(), managementKey: secret() };
    save(storage, draftKey, draft);
  }
  const auth = { ...identity, ...draft };

  try {
    onProgress('正在检查云端空间…');
    const { uploadedIds } = await request({ action: 'begin', ...auth, manifest });
    const uploaded = new Set(uploadedIds);
    for (const { file, dataUrl } of images.values()) {
      if (uploaded.has(file.fileId)) continue;
      onProgress('正在上传照片 ' + (uploaded.size + 1) + ' / ' + images.size + '…');
      await request({ action: 'upload', ...auth, fileId: file.fileId, dataUrl });
      uploaded.add(file.fileId);
    }
    onProgress('正在发布圣诞树…');
    const { shareId } = await request({ action: 'finish', ...auth });
    storage.removeItem(draftKey);
    return shareId;
  } catch (error) {
    if (['上传会话已关闭', '此分享链接已失效，请重新分享'].includes(error.message)) {
      storage.removeItem(draftKey);
    }
    throw error;
  }
}
