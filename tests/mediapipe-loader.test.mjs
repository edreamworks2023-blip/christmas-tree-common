import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CACHE_NAME,
  MODEL_FALLBACK_URLS,
  MODEL_URL,
  WASM_BASE_URL,
  WASM_FALLBACK_BASES,
  createMediaPipeAssetLoader,
} from '../src/interaction/MediaPipeAssetLoader.js';

function createMockCacheStorage(initialEntries = {}) {
  const stores = new Map();
  for (const [name, entries] of Object.entries(initialEntries)) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  return {
    stores,
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const entry = store.get(key);
          return entry ? entry.clone() : undefined;
        },
        async put(key, response) {
          store.set(key, response.clone());
        },
      };
    },
  };
}

function makeStreamResponse(chunks, { status = 200, contentType = 'application/octet-stream', totalBytes } = {}) {
  const resolvedTotal = totalBytes ?? chunks.reduce((s, c) => s + c.byteLength, 0);
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: {
      'content-type': contentType,
      'content-length': String(resolvedTotal),
    },
  });
}

test('rejects 404, text/html fallback responses, and undersized payloads', async () => {
  const loader404 = createMediaPipeAssetLoader({
    fetchFn: async () => new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } }),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loader404.loadAsset({
        cacheKey: 'missing.bin',
        url: './mediapipe/missing.bin',
        minBytes: 4,
      }),
    /无效资源响应 \(404\)/
  );

  const loaderHtml = createMediaPipeAssetLoader({
    fetchFn: async () =>
      new Response('<html>fallback</html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loaderHtml.loadAsset({
        cacheKey: 'html.bin',
        url: './mediapipe/html.bin',
        minBytes: 4,
      }),
    /无效资源响应 \(200\)/
  );

  const loaderSmall = createMediaPipeAssetLoader({
    fetchFn: async () => makeStreamResponse([new Uint8Array([1, 2])]),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loaderSmall.loadAsset({
        cacheKey: 'tiny.bin',
        url: './mediapipe/tiny.bin',
        minBytes: 16,
      }),
    /模型文件大小异常 \(2\)/
  );
});

test('persists downloaded bytes in v0.10.35 Cache API, deletes legacy v0.10.18 cache, and reuses warm cache', async () => {
  const cacheStorage = createMockCacheStorage({
    'galaxy-tree-mediapipe-v0.10.18': {
      './mediapipe-cache/cached.wasm': new Response(new Uint8Array([9, 9, 9, 9])),
    },
    'unrelated-cache': {},
  });
  let networkCalls = 0;
  const payload = new Uint8Array([10, 20, 30, 40, 50]);

  const loader1 = createMediaPipeAssetLoader({
    fetchFn: async (url) => {
      networkCalls++;
      assert.equal(url, './mediapipe/wasm/cached.wasm');
      return makeStreamResponse([payload]);
    },
    cacheStorage,
  });

  const first = await loader1.loadAsset({
    cacheKey: 'cached.wasm',
    url: './mediapipe/wasm/cached.wasm',
    expectedBytes: payload.byteLength,
    minBytes: 4,
    contentType: 'application/wasm',
  });
  assert.deepEqual(first, payload);
  assert.equal(networkCalls, 1);
  assert.equal(cacheStorage.stores.has('galaxy-tree-mediapipe-v0.10.18'), false);
  assert.equal(cacheStorage.stores.has(CACHE_NAME), true);
  assert.equal(cacheStorage.stores.has('unrelated-cache'), true);

  const loader2 = createMediaPipeAssetLoader({
    fetchFn: async () => {
      networkCalls++;
      throw new Error('should not hit network when cached');
    },
    cacheStorage,
  });

  const second = await loader2.loadAsset({
    cacheKey: 'cached.wasm',
    url: './mediapipe/wasm/cached.wasm',
    expectedBytes: payload.byteLength,
    minBytes: 4,
    contentType: 'application/wasm',
  });
  assert.deepEqual(second, payload);
  assert.equal(networkCalls, 1);
});

test('deduplicates concurrent loadBundle calls to one local request per asset and emits monotonic 0..100 progress', async () => {
  const requestedUrls = [];
  const callsByKey = new Map();
  const makeSized = (len, fill) => new Uint8Array(len).fill(fill);
  const loaderBytes = makeSized(60_000, 1);
  const wasmBytes = makeSized(1_200_000, 2);
  const modelBytes = makeSized(1_100_000, 3);

  const fetchFn = async (url) => {
    requestedUrls.push(url);
    const key = url.endsWith('.js') ? 'js' : url.endsWith('.wasm') ? 'wasm' : 'model';
    callsByKey.set(key, (callsByKey.get(key) || 0) + 1);
    const data = key === 'js' ? loaderBytes : key === 'wasm' ? wasmBytes : modelBytes;
    const half = Math.floor(data.byteLength / 2);
    return new Promise((resolve) =>
      setTimeout(
        () => resolve(makeStreamResponse([data.subarray(0, half), data.subarray(half)])),
        15
      )
    );
  };

  const loader = createMediaPipeAssetLoader({ fetchFn, cacheStorage: createMockCacheStorage() });
  const progressEvents = [];

  const preloadPromise = loader.loadBundle({
    loaderFile: 'vision_wasm_internal.js',
    wasmFile: 'vision_wasm_internal.wasm',
  });
  const interactivePromise = loader.loadBundle({
    loaderFile: 'vision_wasm_internal.js',
    wasmFile: 'vision_wasm_internal.wasm',
    onProgress: (pct) => progressEvents.push(pct),
  });

  const [a, b] = await Promise.all([preloadPromise, interactivePromise]);
  assert.equal(a.loaderBytes.byteLength, loaderBytes.byteLength);
  assert.equal(b.wasmBytes.byteLength, wasmBytes.byteLength);
  assert.equal(b.modelBytes.byteLength, modelBytes.byteLength);

  assert.deepEqual(requestedUrls.sort(), [
    `${WASM_BASE_URL}/vision_wasm_internal.js`,
    `${WASM_BASE_URL}/vision_wasm_internal.wasm`,
    MODEL_URL,
  ].sort());
  for (const key of ['js', 'wasm', 'model']) {
    assert.equal(callsByKey.get(key), 1);
  }

  assert.ok(progressEvents.length >= 2);
  assert.equal(progressEvents.at(-1), 100);
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(progressEvents[i] > progressEvents[i - 1]);
  }
});

test('inactivity timeout allows slow-but-active streaming past timeoutMs', async () => {
  const chunks = [
    new Uint8Array([1, 2, 3, 4]),
    new Uint8Array([5, 6, 7, 8]),
    new Uint8Array([9, 10, 11, 12]),
    new Uint8Array([13, 14, 15, 16]),
  ];
  const fetchFn = async () => {
    const stream = new ReadableStream({
      start(controller) {
        chunks.forEach((chunk, index) => {
          setTimeout(() => {
            controller.enqueue(chunk);
            if (index === chunks.length - 1) controller.close();
          }, (index + 1) * 50);
        });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': '16',
      },
    });
  };

  const loader = createMediaPipeAssetLoader({
    fetchFn,
    cacheStorage: null,
    timeoutMs: 80,
    maxTimeoutMs: 600,
  });

  const result = await loader.loadAsset({
    cacheKey: 'slow.bin',
    url: './mediapipe/slow.bin',
    expectedBytes: 16,
    minBytes: 16,
  });
  assert.deepEqual(
    result,
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
  );
});

test('stalled or failed primary URLs fall back to public CDN mirrors and keep progress monotonic', async () => {
  const requestedUrls = [];
  const makeSized = (len, fill) => new Uint8Array(len).fill(fill);
  const loaderBytes = makeSized(60_000, 1);
  const wasmBytes = makeSized(1_200_000, 2);
  const modelBytes = makeSized(1_100_000, 3);
  const cacheStorage = createMockCacheStorage();

  const fetchFn = async (url, { signal } = {}) => {
    requestedUrls.push(url);
    if (url === `${WASM_BASE_URL}/vision_wasm_internal.js`) {
      return new Promise((_, reject) => {
        const onAbort = () => reject(signal.reason || new Error('Aborted'));
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (url === `${WASM_BASE_URL}/vision_wasm_internal.wasm`) {
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } });
    }
    if (url === MODEL_URL) {
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } });
    }
    if (url === `${WASM_FALLBACK_BASES[0]}/vision_wasm_internal.js`) {
      return makeStreamResponse([loaderBytes], { contentType: 'application/javascript' });
    }
    if (url === `${WASM_FALLBACK_BASES[0]}/vision_wasm_internal.wasm`) {
      return makeStreamResponse([wasmBytes.subarray(0, 600_000), wasmBytes.subarray(600_000)], {
        contentType: 'application/wasm',
      });
    }
    if (url === MODEL_FALLBACK_URLS[0]) {
      return makeStreamResponse([modelBytes.subarray(0, 550_000), modelBytes.subarray(550_000)]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const loader = createMediaPipeAssetLoader({
    fetchFn,
    cacheStorage,
    timeoutMs: 60,
    maxTimeoutMs: 400,
  });

  const progressEvents = [];
  const bundle = await loader.loadBundle({
    loaderFile: 'vision_wasm_internal.js',
    wasmFile: 'vision_wasm_internal.wasm',
    onProgress: (pct) => progressEvents.push(pct),
  });

  assert.equal(bundle.loaderBytes.byteLength, loaderBytes.byteLength);
  assert.equal(bundle.wasmBytes.byteLength, wasmBytes.byteLength);
  assert.equal(bundle.modelBytes.byteLength, modelBytes.byteLength);

  assert.ok(requestedUrls.includes(`${WASM_FALLBACK_BASES[0]}/vision_wasm_internal.js`));
  assert.ok(requestedUrls.includes(`${WASM_FALLBACK_BASES[0]}/vision_wasm_internal.wasm`));
  assert.ok(requestedUrls.includes(MODEL_FALLBACK_URLS[0]));

  const cache = cacheStorage.stores.get(CACHE_NAME);
  assert.ok(cache.has('./mediapipe-cache/vision_wasm_internal.js'));
  assert.ok(cache.has('./mediapipe-cache/vision_wasm_internal.wasm'));
  assert.ok(cache.has('./mediapipe-cache/hand_landmarker.task'));

  assert.ok(progressEvents.length >= 2);
  assert.equal(progressEvents.at(-1), 100);
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(progressEvents[i] > progressEvents[i - 1]);
  }
});
