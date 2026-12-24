import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_SHARE_PHOTOS, createTreeShare, readTreeShare, treeShareUrl } from '../src/storage/TreeShare.js';
import { MAX_PHOTOS, sanitizeManifest, validateJpeg } from '../supabase/functions/tree-share/validation.mjs';
import { handleTreeShareAction } from '../supabase/functions/tree-share/handler.mjs';

const VALID_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIyAD//Z';

const photoA = 'data:image/jpeg;base64,YWJj';
const photoB = 'data:image/jpeg;base64,ZGVm';
const greeting = '给朋友的圣诞树';
const snapshot = { greeting, blessing: { to: '给你', lines: ['圣诞快乐'] }, themeId: 'auroraIce' };
const settings = { storage: newStorage(), compress: async (url) => url };

function newStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('publishes the selected tree, uploads each new file once and skips reusable photos', async () => {
  const calls = [];
  const request = async (input) => {
    calls.push(input);
    if (input.action === 'begin') {
      const manifest = sanitizeManifest(input.manifest, input.shareId);
      assert.equal(manifest.greeting, greeting);
      assert.deepEqual(manifest.blessing, snapshot.blessing);
      assert.equal(manifest.themeId, 'auroraIce');
      assert.deepEqual(manifest.photos.map((photo) => photo.fileId), ['photo-1', 'photo-1', 'photo-2']);
      assert.equal(manifest.files[0].sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      return { uploadedIds: ['photo-1'] };
    }
    if (input.action === 'finish') return { shareId: input.shareId };
  };
  const shareId = await createTreeShare({ ...snapshot, photos: [photoA, photoA, photoB] }, {
    ...settings, storage: newStorage(), request,
  });
  assert.deepEqual(calls.map((call) => call.action), ['begin', 'upload', 'finish']);
  assert.equal(calls[1].fileId, 'photo-2');
  assert.equal(calls[1].dataUrl, photoB);
  assert.equal(calls[2].shareId, shareId);
  assert.match(calls[0].browserKey, /^[a-f0-9]{64}$/);
  assert.match(calls[0].managementKey, /^[a-f0-9]{64}$/);
});

test('after an ambiguous finish, retries the same session without losing the published link', async () => {
  const storage = newStorage();
  const requested = [];
  let published = false;
  const request = async (input) => {
    requested.push([input.action, input.shareId]);
    if (input.action === 'begin') return { uploadedIds: published ? ['photo-1'] : [] };
    if (input.action === 'finish') {
      if (!published) {
        published = true;
        throw new Error('连接中断');
      }
      return { shareId: input.shareId };
    }
  };
  const share = { ...snapshot, photos: [photoA] };
  const options = { ...settings, storage, request };
  await assert.rejects(createTreeShare(share, options), /连接中断/);
  const shareId = await createTreeShare(share, options);
  assert.deepEqual(requested, [
    ['begin', shareId], ['upload', shareId], ['finish', shareId],
    ['begin', shareId], ['finish', shareId],
  ]);
  const newId = await createTreeShare(share, options);
  assert.notEqual(newId, shareId);
});

test('reads a link without touching browser credentials and keeps the GitHub Pages subpath', async () => {
  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  const url = treeShareUrl(shareId, 'https://example.com/galaxy-christmas-tree/?old=1#photos');
  assert.equal(url, 'https://example.com/galaxy-christmas-tree/?s=' + shareId);
  const complete = { ...snapshot, photos: [{ id: 'photo-1-0', url: 'https://img.example/a.jpg' }] };
  const read = await readTreeShare(shareId, { request: async (input) => {
    assert.deepEqual(input, { action: 'read', shareId });
    return { snapshot: complete };
  } });
  assert.deepEqual(read, complete);
});

test('begin filters out missing storage objects from uploadedIds and keeps existing ones', async () => {
  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  const browserId = '12345678-1234-4234-8234-123456789abc';
  const key64 = 'a'.repeat(64);
  const refs = [
    { file_id: 'photo-1', object_id: 'obj-1' },
    { file_id: 'photo-2', object_id: 'obj-2' },
  ];
  const objs = [
    { id: 'obj-1', storage_path: 'u/missing.jpg' },
    { id: 'obj-2', storage_path: 'u/present.jpg' },
  ];

  const db = {
    async rpc() {
      return {
        data: { shareId, newBytes: 0, uploadedIds: ['photo-1', 'photo-2'], reusedIds: ['photo-1', 'photo-2'] },
        error: null,
      };
    },
    from(table) {
      const rows = table === 'tree_share_object_refs' ? refs : objs;
      return {
        select() {
          return {
            eq() { return this; },
            in() { return Promise.resolve({ data: rows, error: null }); },
          };
        },
      };
    },
    storage: {
      from() {
        return {
          async createSignedUrls(paths) {
            return {
              data: paths.map((p) =>
                p === 'u/present.jpg'
                  ? { path: p, signedUrl: 'https://example.test/present', error: null }
                  : { path: p, signedUrl: null, error: 'Object not found' }
              ),
              error: null,
            };
          },
        };
      },
    },
  };

  const result = await handleTreeShareAction(
    {
      protocolVersion: 1,
      action: 'begin',
      browserId,
      browserKey: key64,
      shareId,
      managementKey: key64,
      manifest: {
        greeting: 'Hi',
        blessing: { to: '', lines: [] },
        themeId: 'pinkGold',
        photos: [{ fileId: 'photo-1' }, { fileId: 'photo-2' }],
        files: [
          { fileId: 'photo-1', bytes: 100, sha256: 'a'.repeat(64) },
          { fileId: 'photo-2', bytes: 100, sha256: 'b'.repeat(64) },
        ],
      },
    },
    db,
    'c'.repeat(64)
  );

  assert.deepEqual(result.uploadedIds, ['photo-2']);
  assert.deepEqual(result.reusedIds, ['photo-2']);
});

test('upload skips existing storage object when ready, and repairs missing object without double-charging', async () => {
  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  const browserId = '12345678-1234-4234-8234-123456789abc';
  const key64 = 'a'.repeat(64);
  let uploadCalls = 0;
  let rpcActions = [];
  const presentPaths = new Set(['u/present.jpg']);

  const db = {
    async rpc(_name, { p_action }) {
      rpcActions.push(p_action);
      return {
        data: { ready: true, path: presentPaths.has('u/repaired.jpg') ? 'u/present.jpg' : 'u/repaired.jpg' },
        error: null,
      };
    },
    storage: {
      from() {
        return {
          async createSignedUrls(paths) {
            return {
              data: paths.map((p) =>
                presentPaths.has(p)
                  ? { path: p, signedUrl: 'https://example.test/ok', error: null }
                  : { path: p, signedUrl: null, error: 'Object not found' }
              ),
              error: null,
            };
          },
          async upload(path) {
            uploadCalls++;
            presentPaths.add(path);
            return { error: null };
          },
        };
      },
    },
  };

  // Missing object gets repaired via upload
  const repaired = await handleTreeShareAction(
    {
      protocolVersion: 1,
      action: 'upload',
      browserId,
      browserKey: key64,
      shareId,
      managementKey: key64,
      fileId: 'photo-1',
      dataUrl: VALID_JPEG,
    },
    db
  );
  assert.equal(repaired.repaired, true);
  assert.equal(uploadCalls, 1);
  assert.deepEqual(rpcActions, ['upload-start']);

  // Existing object is skipped
  const reused = await handleTreeShareAction(
    {
      protocolVersion: 1,
      action: 'upload',
      browserId,
      browserKey: key64,
      shareId,
      managementKey: key64,
      fileId: 'photo-1',
      dataUrl: VALID_JPEG,
    },
    db
  );
  assert.equal(reused.reused, true);
  assert.equal(uploadCalls, 1);
});

function buildSegment(marker, payload) {
  const length = payload.length + 2;
  return [0xff, marker, (length >> 8) & 0xff, length & 0xff, ...payload];
}

function buildDqt(tableId = 0) {
  return buildSegment(0xdb, [tableId, ...new Array(64).fill(16)]);
}

function buildDht(tableClass, tableId) {
  const counts = new Array(16).fill(0);
  counts[0] = 1;
  return buildSegment(0xc4, [(tableClass << 4) | tableId, ...counts, 0x00]);
}

function buildSof(marker, { width = 10, height = 10, quantizer = 0 } = {}) {
  return buildSegment(marker, [
    8,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    1,
    1,
    0x11,
    quantizer,
  ]);
}

function buildSos({ table = 0x00, ss = 0, se = 63, ahAl = 0 } = {}) {
  return buildSegment(0xda, [1, 1, table, ss, se, ahAl]);
}

function toJpegDataUrl(bytes) {
  return 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64');
}

test('validateJpeg accepts SOF0 before DQT and trailing 0xFF fill bytes before EOI', async () => {
  const sofBeforeDqt = toJpegDataUrl([
    0xff, 0xd8,
    ...buildSof(0xc0),
    ...buildDqt(0),
    ...buildDht(0, 0),
    ...buildDht(1, 0),
    ...buildSos(),
    0x00, 0x00,
    0xff, 0xd9,
  ]);
  const res1 = await validateJpeg(sofBeforeDqt);
  assert.ok(res1.bytes instanceof Uint8Array);
  assert.match(res1.sha256, /^[a-f0-9]{64}$/);

  const withFillBeforeEoi = toJpegDataUrl([
    0xff, 0xd8,
    ...buildDqt(0),
    ...buildSof(0xc0),
    ...buildDht(0, 0),
    ...buildDht(1, 0),
    ...buildSos(),
    0x00, 0xff, 0xff, 0xd9,
  ]);
  const res2 = await validateJpeg(withFillBeforeEoi);
  assert.ok(res2.bytes.length > 0);
});

test('validateJpeg accepts progressive JPEG (SOF2) partial DC-only and AC-only scans', async () => {
  const progressive = toJpegDataUrl([
    0xff, 0xd8,
    ...buildDqt(0),
    ...buildSof(0xc2),
    ...buildDht(0, 0),
    ...buildSos({ table: 0x00, ss: 0, se: 0, ahAl: 0 }),
    0x00,
    ...buildDht(1, 0),
    ...buildSos({ table: 0x00, ss: 1, se: 63, ahAl: 0 }),
    0x00,
    0xff, 0xd9,
  ]);
  const res = await validateJpeg(progressive);
  assert.ok(res.bytes.length > 0);
});

test('validateJpeg rejects missing DQT before SOS, quantizer > 3, and dimensions > 900px', async () => {
  const missingDqt = toJpegDataUrl([
    0xff, 0xd8,
    ...buildSof(0xc0),
    ...buildDht(0, 0),
    ...buildDht(1, 0),
    ...buildSos(),
    0x00,
    0xff, 0xd9,
  ]);
  await assert.rejects(validateJpeg(missingDqt), /JPEG 扫描组件无效/);

  const invalidQuantizer = toJpegDataUrl([
    0xff, 0xd8,
    ...buildDqt(0),
    ...buildSof(0xc0, { quantizer: 4 }),
    ...buildDht(0, 0),
    ...buildDht(1, 0),
    ...buildSos(),
    0x00,
    0xff, 0xd9,
  ]);
  await assert.rejects(validateJpeg(invalidQuantizer), /JPEG 图像组件无效/);

  const oversized = toJpegDataUrl([
    0xff, 0xd8,
    ...buildDqt(0),
    ...buildSof(0xc0, { width: 901, height: 100 }),
    ...buildDht(0, 0),
    ...buildDht(1, 0),
    ...buildSos(),
    0x00,
    0xff, 0xd9,
  ]);
  await assert.rejects(validateJpeg(oversized), /照片尺寸需在 900px 以内/);
});

test('shares and reads a tree cleanly with zero photos', async () => {
  const calls = [];
  const request = async (input) => {
    calls.push(input);
    if (input.action === 'begin') {
      const manifest = sanitizeManifest(input.manifest, input.shareId);
      assert.equal(manifest.photos.length, 0);
      assert.equal(manifest.files.length, 0);
      assert.equal(manifest.totalBytes, 0);
      return { uploadedIds: [] };
    }
    if (input.action === 'finish') return { shareId: input.shareId };
    if (input.action === 'read') {
      return {
        snapshot: {
          version: 1,
          greeting,
          blessing: snapshot.blessing,
          themeId: 'auroraIce',
          photos: [],
        },
      };
    }
  };

  const shareId = await createTreeShare({ ...snapshot, photos: [] }, {
    ...settings, storage: newStorage(), request,
  });
  assert.deepEqual(calls.map((c) => c.action), ['begin', 'finish']);

  const read = await readTreeShare(shareId, { request });
  assert.deepEqual(read.photos, []);
});

test('handleTreeShareAction read with zero photos returns empty photos without signing URLs', async () => {
  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  let signedCalled = false;
  const db = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return {
            data: {
              updated_at: '2026-12-04T00:00:00Z',
              snapshot: {
                version: 1,
                greeting: 'Hi',
                blessing: { to: '', lines: [] },
                themeId: 'classicEmerald',
                photos: [],
                objects: {},
              },
            },
            error: null,
          };
        },
      };
    },
    storage: {
      from() {
        return {
          async createSignedUrls() {
            signedCalled = true;
            throw new Error('should not be called');
          },
        };
      },
    },
  };

  const result = await handleTreeShareAction({ action: 'read', shareId }, db);
  assert.equal(signedCalled, false);
  assert.deepEqual(result.snapshot.photos, []);
});

test('sanitizeManifest rejects empty photos paired with non-empty files', () => {
  assert.throws(
    () =>
      sanitizeManifest(
        {
          photos: [],
          files: [{ fileId: 'photo-1', bytes: 100, sha256: 'a'.repeat(64) }],
        },
        '95c39200-6ebb-4ee8-8fd1-fc323b236d3b'
      ),
    /不符合要求/
  );
});

test('enforces maximum of 25 photos per share on client and server manifest', async () => {
  assert.equal(MAX_SHARE_PHOTOS, 25);
  assert.equal(MAX_PHOTOS, 25);

  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  const makeFiles = (count) =>
    Array.from({ length: count }, (_, i) => ({
      fileId: `photo-${i + 1}`,
      bytes: 100,
      sha256: i.toString(16).padStart(64, '0'),
    }));
  const makePhotos = (count) =>
    Array.from({ length: count }, (_, i) => ({ fileId: `photo-${i + 1}` }));

  const valid = sanitizeManifest(
    { greeting, blessing: snapshot.blessing, themeId: 'classicEmerald', photos: makePhotos(25), files: makeFiles(25) },
    shareId
  );
  assert.equal(valid.photos.length, 25);

  assert.throws(
    () =>
      sanitizeManifest(
        { greeting, blessing: snapshot.blessing, themeId: 'classicEmerald', photos: makePhotos(26), files: makeFiles(26) },
        shareId
      ),
    /25 张上限/
  );

  await assert.rejects(
    createTreeShare({ ...snapshot, photos: new Array(26).fill(photoA) }, {
      ...settings,
      storage: newStorage(),
      request: async () => {
        throw new Error('should not call request');
      },
    }),
    /25 张照片/
  );
});

test('handleTreeShareAction begin enforces 25 active cloud photos per user while allowing reuse', async () => {
  const shareId = '95c39200-6ebb-4ee8-8fd1-fc323b236d3b';
  const browserId = '12345678-1234-4234-8234-123456789abc';
  const key64 = 'a'.repeat(64);

  const owned = Array.from({ length: 20 }, (_, i) => ({
    sha256: `e${i.toString(16).padStart(63, '0')}`,
  }));

  const makeDb = () => ({
    async rpc() {
      return { data: { shareId, newBytes: 500, uploadedIds: [], reusedIds: [] }, error: null };
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        in() {
          return Promise.resolve({
            data: table === 'tree_share_objects' ? owned : [],
            error: null,
          });
        },
      };
    },
  });

  const makeBeginInput = (files) => ({
    protocolVersion: 1,
    action: 'begin',
    browserId,
    browserKey: key64,
    shareId,
    managementKey: key64,
    manifest: {
      greeting: 'Hi',
      blessing: { to: '', lines: [] },
      themeId: 'classicEmerald',
      photos: files.map((f) => ({ fileId: f.fileId })),
      files,
    },
  });

  // 20 existing + 6 new = 26 -> rejected
  const sixNew = Array.from({ length: 6 }, (_, i) => ({
    fileId: `new-${i + 1}`,
    bytes: 100,
    sha256: `f${i.toString(16).padStart(63, '0')}`,
  }));
  await assert.rejects(
    handleTreeShareAction(makeBeginInput(sixNew), makeDb(), 'c'.repeat(64)),
    /最多可上传 25 张照片/
  );

  // 20 existing + 5 new = 25 -> allowed
  const fiveNew = sixNew.slice(0, 5);
  const okNew = await handleTreeShareAction(makeBeginInput(fiveNew), makeDb(), 'c'.repeat(64));
  assert.equal(okNew.shareId, shareId);

  // 20 existing + 6 reused hashes = 20 total -> allowed
  const reusedSix = owned.slice(0, 6).map((row, i) => ({
    fileId: `reuse-${i + 1}`,
    bytes: 100,
    sha256: row.sha256,
  }));
  const okReuse = await handleTreeShareAction(makeBeginInput(reusedSix), makeDb(), 'c'.repeat(64));
  assert.equal(okReuse.shareId, shareId);
});

test('creates share cleanly when crypto.randomUUID and crypto.subtle are unavailable', async () => {
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const nativeCrypto = globalThis.crypto;
  const multiBlockBytes = new Uint8Array(150);
  for (let i = 0; i < multiBlockBytes.length; i++) multiBlockBytes[i] = (i * 31 + 7) & 0xff;
  const multiBlockPhoto =
    'data:image/jpeg;base64,' + Buffer.from(multiBlockBytes).toString('base64');
  const expectedMultiBlockHash = Array.from(
    new Uint8Array(await nativeCrypto.subtle.digest('SHA-256', multiBlockBytes)),
    (b) => b.toString(16).padStart(2, '0')
  ).join('');

  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    value: {
      getRandomValues: (arr) => nativeCrypto.getRandomValues(arr),
    },
    configurable: true,
  });

  try {
    const calls = [];
    const request = async (input) => {
      calls.push(input);
      if (input.action === 'begin') {
        const manifest = sanitizeManifest(input.manifest, input.shareId);
        assert.equal(manifest.files.length, 3);
        return { uploadedIds: [] };
      }
      if (input.action === 'finish') return { shareId: input.shareId };
    };

    const shareId = await createTreeShare(
      { ...snapshot, photos: [photoA, photoB, multiBlockPhoto] },
      { ...settings, storage: newStorage(), request }
    );

    const beginCall = calls.find((call) => call.action === 'begin');
    assert.ok(beginCall);
    assert.match(beginCall.browserId, uuidV4);
    assert.match(beginCall.shareId, uuidV4);
    assert.equal(beginCall.shareId, shareId);
    assert.match(beginCall.browserKey, /^[a-f0-9]{64}$/);
    assert.match(beginCall.managementKey, /^[a-f0-9]{64}$/);
    assert.equal(
      beginCall.manifest.files[0].sha256,
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    assert.equal(beginCall.manifest.files[2].sha256, expectedMultiBlockHash);
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'crypto', originalDescriptor);
    }
  }
});
