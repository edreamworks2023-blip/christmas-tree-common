const DB_NAME = 'GalaxyTreePhotosDB';
const STORE_NAME = 'photos';
const DB_VERSION = 1;

/**
 * 将用户上传的任意图片文件统一规范化为 sRGB 像素的 JPEG DataURL，
 * 最长边限制在 1024px，防止大图占满显存及广色域偏色。
 */
export function normalizeImageFile(file, { maxSide = 1024, quality = 0.88, maxBytes = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片解码失败'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height, 1));
        let w = Math.max(1, Math.round(img.width * scale));
        let h = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { colorSpace: 'srgb' }) || canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('无法创建图片画布'));
          return;
        }
        while (true) {
          canvas.width = w;
          canvas.height = h;
          ctx.fillStyle = '#09070c';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
          const bytes = (dataUrl.length - 23) * 3 / 4 - padding;
          if (dataUrl.startsWith('data:image/jpeg;base64,') && bytes <= maxBytes) {
            resolve({ dataUrl, width: w, height: h });
            return;
          }
          if (Math.max(w, h) <= 64) {
            reject(new Error('无法将照片压缩到分享大小'));
            return;
          }
          w = Math.max(1, Math.floor(w * 0.8));
          h = Math.max(1, Math.floor(h * 0.8));
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export class PhotoStore {
  constructor() {
    this.db = null;
    this.memory = [];
  }

  async init() {
    if (!('indexedDB' in window)) return;
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('IndexedDB unavailable, using in-memory store:', err);
      this.db = null;
    }
  }

  async getAll() {
    if (!this.db) return [...this.memory];
    return new Promise((resolve) => {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([...this.memory]);
      } catch {
        resolve([...this.memory]);
      }
    });
  }

  async add(item) {
    this.memory.push(item);
    if (!this.db) return;
    return new Promise((resolve) => {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async remove(id) {
    this.memory = this.memory.filter((p) => p.id !== id);
    if (!this.db) return;
    return new Promise((resolve) => {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clear() {
    this.memory = [];
    if (!this.db) return;
    return new Promise((resolve) => {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
