const CACHE_PREFIX = 'galaxy-tree-mediapipe-';
export const CACHE_NAME = 'galaxy-tree-mediapipe-v0.10.35';

export const WASM_BASE_URL = './mediapipe/wasm';
export const MODEL_URL = './mediapipe/hand_landmarker.task';

export const WASM_FALLBACK_BASES = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm',
  'https://unpkg.com/@mediapipe/tasks-vision@0.10.35/wasm',
];
export const MODEL_FALLBACK_URLS = [
  'https://cdn.jsdelivr.net/gh/zwxll/galaxy-christmas-tree@main/public/mediapipe/hand_landmarker.task',
  'https://fastly.jsdelivr.net/gh/zwxll/galaxy-christmas-tree@main/public/mediapipe/hand_landmarker.task',
];

export const EXPECTED_BYTES = {
  'vision_wasm_internal.js': 322_044,
  'vision_wasm_internal.wasm': 11_153_617,
  'vision_wasm_nosimd_internal.js': 321_847,
  'vision_wasm_nosimd_internal.wasm': 10_481_398,
  'hand_landmarker.task': 7_819_105,
};

export const MIN_BYTES = {
  loader: 50_000,
  wasm: 1_000_000,
  model: 1_000_000,
};

async function cleanupStaleCaches(cacheStorage) {
  if (!cacheStorage?.keys || !cacheStorage?.delete) return;
  try {
    const names = await cacheStorage.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
        .map((name) => cacheStorage.delete(name))
    );
  } catch {
    // 忽略旧缓存清理异常
  }
}

async function openCache(cacheStorage, state) {
  if (!cacheStorage?.open) return null;
  if (!state.cleaned) {
    state.cleaned = true;
    await cleanupStaleCaches(cacheStorage);
  }
  try {
    return await cacheStorage.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function readResponseBytes(response, { expectedBytes = 0, onChunk, onActivity } = {}) {
  const headerLen = Number(response?.headers?.get?.('content-length')) || 0;
  const baseTotal = Math.max(headerLen, expectedBytes || 0);

  if (!response?.body?.getReader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    onActivity?.();
    const total = Math.max(baseTotal, buf.byteLength);
    onChunk?.(buf.byteLength, total);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value?.byteLength) {
      onActivity?.();
      chunks.push(value);
      loaded += value.byteLength;
      const total = Math.max(baseTotal, loaded);
      onChunk?.(Math.min(loaded, total), total);
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function fetchAsset(url, { fetchFn, timeoutMs = 20_000, maxTimeoutMs, expectedBytes = 0, minBytes = 1, onChunk }) {
  if (typeof fetchFn !== 'function') {
    throw new Error('当前环境不支持网络请求');
  }
  const controller = new AbortController();
  const resolvedMax = maxTimeoutMs ?? (timeoutMs >= 1000 ? Math.max(timeoutMs * 6, 120_000) : Math.max(timeoutMs * 4, 200));
  let idleTimer = 0;
  const abortTimeout = () => controller.abort(new Error('Request timeout'));
  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(abortTimeout, timeoutMs);
  };
  resetIdleTimer();
  const maxTimer = setTimeout(abortTimeout, resolvedMax);

  try {
    const response = await fetchFn(url, { signal: controller.signal });
    resetIdleTimer();
    const contentType = (response?.headers?.get?.('content-type') || '').toLowerCase();
    if (!response?.ok || contentType.includes('text/html')) {
      response?.body?.cancel?.().catch?.(() => {});
      throw new Error(`无效资源响应 (${response?.status || 0}): ${url}`);
    }
    const bytes = await readResponseBytes(response, {
      expectedBytes,
      onChunk,
      onActivity: resetIdleTimer,
    });
    if (bytes.byteLength < minBytes) {
      throw new Error(`模型文件大小异常 (${bytes.byteLength})`);
    }
    return bytes;
  } catch (err) {
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error ? controller.signal.reason : new Error('Request timeout');
    }
    throw err;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(maxTimer);
  }
}

export function createMediaPipeAssetLoader({
  fetchFn = globalThis.fetch?.bind(globalThis),
  cacheStorage = globalThis.caches,
  timeoutMs = 20_000,
  maxTimeoutMs,
} = {}) {
  const memory = new Map();
  const inflight = new Map();
  const cacheState = { cleaned: false };

  async function loadAsset({
    cacheKey,
    url,
    urls,
    expectedBytes = 0,
    minBytes = 1,
    contentType = 'application/octet-stream',
    onProgress,
  }) {
    if (memory.has(cacheKey)) {
      const cachedBytes = memory.get(cacheKey);
      onProgress?.(cachedBytes.byteLength, cachedBytes.byteLength);
      return cachedBytes;
    }

    if (inflight.has(cacheKey)) {
      const entry = inflight.get(cacheKey);
      if (onProgress) {
        entry.listeners.add(onProgress);
        if (entry.loaded > 0) onProgress(entry.loaded, entry.total);
      }
      return entry.promise;
    }

    const entry = {
      loaded: 0,
      total: expectedBytes || minBytes,
      listeners: new Set(onProgress ? [onProgress] : []),
      promise: null,
    };

    const notify = (loaded, total) => {
      entry.loaded = loaded;
      entry.total = total;
      for (const listener of entry.listeners) {
        listener(loaded, total);
      }
    };

    entry.promise = (async () => {
      const cacheReqKey = `./mediapipe-cache/${cacheKey}`;
      const cache = await openCache(cacheStorage, cacheState);
      if (cache) {
        try {
          const hit = await cache.match(cacheReqKey);
          if (hit) {
            const bytes = new Uint8Array(await hit.arrayBuffer());
            if (bytes.byteLength >= minBytes) {
              memory.set(cacheKey, bytes);
              notify(bytes.byteLength, bytes.byteLength);
              return bytes;
            }
          }
        } catch {
          // 忽略缓存读取异常，回退网络下载
        }
      }

      const candidates = Array.isArray(urls) && urls.length ? urls : [url];
      let bytes = null;
      let lastError = null;
      for (const candidateUrl of candidates) {
        try {
          bytes = await fetchAsset(candidateUrl, {
            fetchFn,
            timeoutMs,
            maxTimeoutMs,
            expectedBytes,
            minBytes,
            onChunk: notify,
          });
          break;
        } catch (err) {
          lastError = err;
        }
      }
      if (!bytes) throw lastError;

      memory.set(cacheKey, bytes);
      if (cache && typeof Response !== 'undefined') {
        try {
          await cache.put(
            cacheReqKey,
            new Response(bytes, {
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(bytes.byteLength),
              },
            })
          );
        } catch {
          // 忽略配额限制等写入异常
        }
      }
      notify(bytes.byteLength, bytes.byteLength);
      return bytes;
    })();

    inflight.set(cacheKey, entry);
    try {
      return await entry.promise;
    } finally {
      inflight.delete(cacheKey);
      entry.listeners.clear();
    }
  }

  async function loadBundle({
    loaderFile = 'vision_wasm_internal.js',
    wasmFile = 'vision_wasm_internal.wasm',
    onProgress,
  } = {}) {
    const slots = [
      { loaded: 0, total: EXPECTED_BYTES[loaderFile] || 322_044 },
      { loaded: 0, total: EXPECTED_BYTES[wasmFile] || 11_153_617 },
      { loaded: 0, total: EXPECTED_BYTES['hand_landmarker.task'] || 7_819_105 },
    ];
    let completed = 0;
    let lastPct = -1;

    const emitCombined = () => {
      if (!onProgress) return;
      const sumLoaded = slots.reduce((sum, s) => sum + s.loaded, 0);
      const sumTotal = Math.max(1, slots.reduce((sum, s) => sum + s.total, 0));
      let pct = Math.floor((sumLoaded / sumTotal) * 100);
      pct = completed < slots.length ? Math.min(99, Math.max(0, pct)) : 100;
      if (pct > lastPct) {
        lastPct = pct;
        onProgress(pct);
      }
    };

    const track = (index, promise) =>
      promise.then((bytes) => {
        slots[index].loaded = bytes.byteLength;
        slots[index].total = bytes.byteLength;
        completed++;
        emitCombined();
        return bytes;
      });

    const onSlotProgress = (index) => (loaded, total) => {
      slots[index].loaded = loaded;
      slots[index].total = Math.max(slots[index].total, total);
      emitCombined();
    };

    const [loaderBytes, wasmBytes, modelBytes] = await Promise.all([
      track(
        0,
        loadAsset({
          cacheKey: loaderFile,
          url: `${WASM_BASE_URL}/${loaderFile}`,
          urls: [`${WASM_BASE_URL}/${loaderFile}`, ...WASM_FALLBACK_BASES.map((base) => `${base}/${loaderFile}`)],
          expectedBytes: slots[0].total,
          minBytes: MIN_BYTES.loader,
          contentType: 'application/javascript',
          onProgress: onSlotProgress(0),
        })
      ),
      track(
        1,
        loadAsset({
          cacheKey: wasmFile,
          url: `${WASM_BASE_URL}/${wasmFile}`,
          urls: [`${WASM_BASE_URL}/${wasmFile}`, ...WASM_FALLBACK_BASES.map((base) => `${base}/${wasmFile}`)],
          expectedBytes: slots[1].total,
          minBytes: MIN_BYTES.wasm,
          contentType: 'application/wasm',
          onProgress: onSlotProgress(1),
        })
      ),
      track(
        2,
        loadAsset({
          cacheKey: 'hand_landmarker.task',
          url: MODEL_URL,
          urls: [MODEL_URL, ...MODEL_FALLBACK_URLS],
          expectedBytes: slots[2].total,
          minBytes: MIN_BYTES.model,
          contentType: 'application/octet-stream',
          onProgress: onSlotProgress(2),
        })
      ),
    ]);

    return { loaderBytes, wasmBytes, modelBytes };
  }

  return { loadAsset, loadBundle };
}

export const mediaPipeAssetLoader = createMediaPipeAssetLoader();
