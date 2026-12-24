import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canShareImageFile,
  isMobileDevice,
  savePosterImage,
} from '../src/ui/TreeShareDialog.js';

function createMockDoc() {
  const appended = [];
  const removed = [];
  const clicked = [];
  const doc = {
    body: {
      append(node) {
        appended.push(node);
      },
    },
    createElement(tag) {
      return {
        tag,
        href: '',
        download: '',
        click() {
          clicked.push(this);
        },
        remove() {
          removed.push(this);
        },
      };
    },
  };
  return { doc, appended, removed, clicked };
}

test('mobile share invokes navigator.share synchronously with only { files } and skips anchor download', async () => {
  const file = new File(['jpeg'], '星河圣诞树分享海报.jpg', { type: 'image/jpeg' });
  const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
  const { doc, appended } = createMockDoc();
  const sharePayloads = [];
  let invokedSync = false;

  const nav = {
    canShare(data) {
      return Array.isArray(data?.files) && data.files.length === 1;
    },
    share(data) {
      invokedSync = true;
      sharePayloads.push(data);
      return Promise.resolve();
    },
  };

  assert.equal(canShareImageFile(file, nav), true);
  const promise = savePosterImage({
    blob,
    file,
    filename: '星河圣诞树分享海报.jpg',
    mobile: true,
    nav,
    doc,
  });
  assert.equal(invokedSync, true);

  const res = await promise;
  assert.equal(res.outcome, 'shared');
  assert.equal(sharePayloads.length, 1);
  assert.deepEqual(Object.keys(sharePayloads[0]), ['files']);
  assert.equal(sharePayloads[0].files[0], file);
  assert.equal(appended.length, 0);
});

test('mobile share cancellation returns cancelled outcome without falling back to anchor download', async () => {
  const file = new File(['jpeg'], '星河圣诞树分享海报.jpg', { type: 'image/jpeg' });
  const { doc, appended } = createMockDoc();
  const nav = {
    canShare: () => true,
    share: () => Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })),
  };

  const res = await savePosterImage({
    blob: file,
    file,
    filename: '星河圣诞树分享海报.jpg',
    mobile: true,
    nav,
    doc,
  });

  assert.equal(res.outcome, 'cancelled');
  assert.equal(appended.length, 0);
});

test('mobile browsers without file sharing fall back to long-press album instruction without downloading', async () => {
  const file = new File(['jpeg'], '星河圣诞树分享海报.jpg', { type: 'image/jpeg' });
  const { doc, appended } = createMockDoc();
  const nav = {
    canShare: () => false,
    share: () => Promise.resolve(),
  };

  assert.equal(canShareImageFile(file, nav), false);
  const res = await savePosterImage({
    blob: file,
    file,
    filename: '星河圣诞树分享海报.jpg',
    mobile: true,
    nav,
    doc,
  });

  assert.equal(res.outcome, 'long-press');
  assert.match(res.message, /长按/);
  assert.equal(appended.length, 0);
});

test('desktop downloads PNG poster via temporary anchor element', async () => {
  const blob = new Blob(['png'], { type: 'image/png' });
  const { doc, appended, removed, clicked } = createMockDoc();
  const createdUrls = [];
  const urlApi = {
    createObjectURL(b) {
      createdUrls.push(b);
      return 'blob:poster-1';
    },
    revokeObjectURL() {},
  };

  const res = await savePosterImage({
    blob,
    file: null,
    filename: '星河圣诞树分享海报.png',
    mobile: false,
    doc,
    urlApi,
  });

  assert.equal(res.outcome, 'downloaded');
  assert.equal(createdUrls.length, 1);
  assert.equal(appended.length, 1);
  assert.equal(clicked.length, 1);
  assert.equal(removed.length, 1);
  assert.equal(clicked[0].download, '星河圣诞树分享海报.png');
  assert.equal(clicked[0].href, 'blob:poster-1');
});

test('isMobileDevice detects mobile userAgents and coarse pointers', () => {
  assert.equal(
    isMobileDevice({ matchMedia: () => ({ matches: false }) }, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' }),
    true
  );
  assert.equal(
    isMobileDevice({ matchMedia: () => ({ matches: false }) }, { userAgent: 'MicroMessenger/8.0' }),
    true
  );
  assert.equal(
    isMobileDevice({ matchMedia: () => ({ matches: true }) }, { userAgent: 'Desktop' }),
    true
  );
  assert.equal(
    isMobileDevice({ matchMedia: () => ({ matches: false }) }, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }),
    false
  );
});
