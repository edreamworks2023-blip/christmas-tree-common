import {
  MAX_SHARE_PHOTOS, createTreeShare, requestTreeShare, treeShareIdentity, treeShareUrl,
} from '../storage/TreeShare.js';
import { renderTreeSharePoster } from './TreeSharePoster.js';

const SHARER_NAME_KEY = 'galaxy_tree_sharer_name';
const SUPPORT_QR_URL = './images/support-alipay.jpg';
const UPLOAD_QR_DURATION_MS = 6000;
const UPLOAD_NOTICE_DURATION_MS = 6000;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function createSupportNoticeSection() {
  const supportSection = element('section', '', 'tree-share-notice');
  const usage = element('p');
  usage.append(
    '该网站使用者已超 ',
    element('strong', '3000 人以上', 'tree-share-notice-accent'),
    '。如果这份作品给您带来了温暖，制作不易，你的支持是我最大的动力！',
  );

  const support = element('p', '如果这个作品给你或重要的人带去了冬日里的浪漫与快乐，欢迎稍微支持一下我的作品，感谢使用！');

  const tip = element('p');
  tip.append(
    '您可截图用支付宝扫下面的码支付 ',
    element('strong', '任意你想支付的金额（1、2、5、10 等）', 'tree-share-notice-accent'),
    '。感谢您的支持。',
  );

  const qr = element('img', '', 'tree-share-support-qr');
  qr.src = SUPPORT_QR_URL;
  qr.alt = '支付宝赞赏二维码';
  qr.loading = 'eager';
  qr.decoding = 'sync';

  supportSection.append(
    element('strong', '作者：资源告急', 'tree-share-notice-title'),
    usage,
    support,
    tip,
    qr,
  );
  return supportSection;
}

function createUploadNoticeCard() {
  const card = element('div', '', 'tree-share-uploading-card');
  const head = element('div', '', 'tree-share-uploading-head');
  const spinner = element('span', '', 'tree-share-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  const progress = element('span', '正在准备上传…', 'tree-share-uploading-progress');
  head.append(spinner, progress);

  const supportSection = createSupportNoticeSection();

  const openSourceSection = element('section', '', 'tree-share-notice hidden');
  openSourceSection.append(
    element('strong', '开源说明与版权声明', 'tree-share-notice-title'),
    element('p', '欢迎大家体验和使用本开源项目！如果喜欢这个项目，欢迎点一个 Star ⭐ 支持一下！'),
  );

  const tutorial = element('p');
  tutorial.append(
    '想查看项目演示效果和详细使用教程，欢迎关注我的抖音号：',
    element('strong', 'Vvxxx1223', 'tree-share-notice-accent'),
    '，抖音里有详细使用教程。',
  );

  const copyright = element('p');
  copyright.append(
    element('strong', '原创声明：', 'tree-share-notice-accent'),
    '本项目代码与视觉/交互设计均为个人倾心打造。如需基于本项目进行二次创作、转载、视频展示或用于其他场景，请务必明确标注原创来源与作者信息（本 GitHub 仓库及抖音号 Vvxxx1223）；未经授权严禁抹除署名、倒卖或违规商用，侵权必究。',
  );
  openSourceSection.append(tutorial, copyright);

  card.append(head, supportSection, openSourceSection);

  let timerId = 0;
  let disposed = false;
  let showcaseResolved = false;
  let resolveShowcase;
  const minShowcaseDone = new Promise((resolve) => { resolveShowcase = resolve; });
  const finishShowcase = () => {
    if (showcaseResolved) return;
    showcaseResolved = true;
    resolveShowcase();
  };

  timerId = setTimeout(() => {
    if (disposed) return;
    supportSection.classList.add('hidden');
    openSourceSection.classList.remove('hidden');
    timerId = setTimeout(() => {
      if (disposed) return;
      finishShowcase();
    }, UPLOAD_NOTICE_DURATION_MS);
  }, UPLOAD_QR_DURATION_MS);

  const dispose = () => {
    disposed = true;
    clearTimeout(timerId);
    finishShowcase();
  };

  return { card, progress, minShowcaseDone, dispose };
}

function button(text, onClick, className = 'tool-btn') {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function loadSharerName() {
  try {
    return localStorage.getItem(SHARER_NAME_KEY) || '';
  } catch {
    return '';
  }
}

function saveSharerName(name) {
  try {
    if (name) localStorage.setItem(SHARER_NAME_KEY, name);
    else localStorage.removeItem(SHARER_NAME_KEY);
  } catch {
    // 忽略本地存储异常
  }
}

export function isMobileDevice(win = globalThis.window, nav = globalThis.navigator) {
  const ua = nav?.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|MicroMessenger/i.test(ua)) return true;
  return Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
}

function canvasToBlob(canvas, type, quality) {
  if (!canvas?.toBlob) return Promise.resolve(null);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob || null), type, quality);
  });
}

export function canShareImageFile(file, nav = globalThis.navigator) {
  if (!file || typeof nav?.share !== 'function') return false;
  if (typeof nav.canShare !== 'function') return true;
  try {
    return Boolean(nav.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export function savePosterImage({
  blob,
  file,
  filename,
  mobile = isMobileDevice(),
  nav = globalThis.navigator,
  doc = globalThis.document,
  urlApi = globalThis.URL,
}) {
  if (mobile) {
    if (canShareImageFile(file, nav)) {
      const sharePromise = nav.share({ files: [file] });
      return Promise.resolve(sharePromise).then(
        () => ({ outcome: 'shared', message: '已调起系统保存，请在相册中查看海报照片。' }),
        (err) =>
          err?.name === 'AbortError'
            ? { outcome: 'cancelled', message: '已取消系统保存，也可直接长按上方海报选择「存储到照片」。' }
            : { outcome: 'long-press', message: '当前浏览器不支持一键存相册，请直接长按上方海报选择「存储到照片 / 保存图片」。' }
      );
    }
    return Promise.resolve({
      outcome: 'long-press',
      message: '请直接长按上方海报照片，选择「保存到相册 / 存储到照片」。',
    });
  }

  if (!blob) {
    return Promise.resolve({ outcome: 'error', message: '海报导出失败，请右键海报保存' });
  }
  const href = urlApi.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = filename;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => urlApi.revokeObjectURL(href), 15000);
  return Promise.resolve({ outcome: 'downloaded', message: '海报已开始下载。' });
}

export class TreeShareDialog {
  constructor(getTree) {
    this.getTree = getTree;
    this.dialog = document.getElementById('tree-share-dialog');
    this.title = document.getElementById('tree-share-title');
    this.content = document.getElementById('tree-share-content');
    this.status = document.getElementById('tree-share-status');
    this.closeButton = document.getElementById('tree-share-close');
    this.dialog.addEventListener('cancel', (event) => {
      if (this.closeButton.disabled) event.preventDefault();
    });
    document.getElementById('btn-tree-share').addEventListener('click', () => this.selectPhotos());
    document.getElementById('btn-tree-share-manage').addEventListener('click', () => {
      this.open('管理分享');
      this.manage();
    });
    document.getElementById('btn-support-qr')?.addEventListener('click', () => {
      this.showSupportQr();
    });
  }

  open(title) {
    this.title.textContent = title;
    this.content.replaceChildren();
    this.status.textContent = '';
    if (!this.dialog.open) this.dialog.showModal();
  }

  showSupportQr() {
    this.open('赞赏二维码');
    this.content.append(createSupportNoticeSection());
  }

  selectPhotos() {
    this.open('分享圣诞树');
    if (typeof Image === 'function') {
      const qr = new Image();
      qr.src = SUPPORT_QR_URL;
    }
    const tree = this.getTree();
    const note = element('p', '当前主题、祝福语和选中的照片（可选）将一起生成分享海报。拿到链接或二维码的人都能查看。', 'photo-modal-tip');
    const sharerField = element('label', '', 'blessing-field');
    sharerField.append(element('span', '分享者署名（选填，将印在海报上）'));
    const sharerInput = element('input', '', 'blessing-input');
    sharerInput.type = 'text';
    sharerInput.maxLength = 24;
    sharerInput.placeholder = '例如：你的名字 / 小星';
    sharerInput.value = loadSharerName();
    sharerField.append(sharerInput);

    const grid = element('div', '', 'photo-grid tree-share-selection');
    const choices = tree.photos.map((src, index) => {
      const card = element('label', '', 'photo-thumb-card');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', '选择第 ' + (index + 1) + ' 张照片');
      checkbox.checked = index < MAX_SHARE_PHOTOS;
      const img = element('img');
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      card.append(img, checkbox);
      grid.append(card);
      return checkbox;
    });
    const form = element('div', '', 'tree-share-form');
    const actions = element('div', '', 'photo-modal-actions');
    const submit = button('上传并生成分享海报', async () => {
      const photos = tree.photos.filter((_, index) => choices[index].checked);
      const sharerName = sharerInput.value.trim();
      saveSharerName(sharerName);
      submit.disabled = this.closeButton.disabled = sharerInput.disabled = true;
      choices.forEach((choice) => { choice.disabled = true; });
      const { card, progress, minShowcaseDone, dispose } = createUploadNoticeCard();
      form.classList.add('hidden');
      this.content.append(card);
      this.status.textContent = '';
      try {
        const treeCanvas = tree.captureTree?.();
        const id = await createTreeShare({ ...tree, photos }, {
          onProgress: (message) => { progress.textContent = message; },
        });
        progress.textContent = '分享已就绪，即将展示海报…';
        await minShowcaseDone;
        await this.showLink(id, {
          greeting: tree.greeting,
          blessing: tree.blessing,
          sharerName,
          themeId: tree.themeId,
          photoCount: photos.length,
          treeCanvas,
        });
      } catch (error) {
        card.remove();
        form.classList.remove('hidden');
        this.status.textContent = error.message;
      } finally {
        dispose();
        this.closeButton.disabled = sharerInput.disabled = false;
        choices.forEach((choice) => { choice.disabled = false; });
        submit.disabled = false;
      }
    }, 'tool-btn active');
    const update = () => {
      const count = choices.filter((choice) => choice.checked).length;
      if (!tree.photos.length) {
        this.status.textContent = '当前未上传照片 · 可直接分享圣诞树与冬日祝福';
      } else if (!count) {
        this.status.textContent = '已选 0 张照片 · 将仅分享圣诞树与冬日祝福';
      } else {
        this.status.textContent = '已选 ' + count + ' 张 · 每份最多 ' + MAX_SHARE_PHOTOS + ' 张';
      }
      submit.textContent = count > 0 ? '上传并生成分享海报' : '生成分享海报';
      submit.disabled = count > MAX_SHARE_PHOTOS;
    };
    grid.addEventListener('change', update);
    actions.append(submit);
    if (tree.photos.length) {
      form.append(note, sharerField, grid, actions);
    } else {
      form.append(note, sharerField, actions);
    }
    this.content.append(form);
    update();
  }

  async showLink(shareId, meta = {}) {
    this.open('圣诞树分享海报');
    const url = treeShareUrl(shareId);
    const note = element('p', '保存海报后发送到微信，好友扫码即可观赏圣诞树与照片。', 'photo-modal-tip');
    const field = element('input', '', 'blessing-input tree-share-link');
    field.readOnly = true;
    field.value = url;
    field.setAttribute('aria-label', '分享链接');
    field.addEventListener('focus', () => field.select());
    const actions = element('div', '', 'photo-modal-actions');
    const open = element('a', '打开分享', 'tool-btn');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener';
    actions.append(button('复制链接', async () => {
      try {
        await navigator.clipboard.writeText(url);
        this.status.textContent = '链接已复制';
      } catch {
        field.focus();
        this.status.textContent = '请手动复制选中的链接';
      }
    }), open);
    this.content.append(note, field, actions);
    this.status.textContent = '正在合成分享海报…';
    try {
      const tree = this.getTree();
      const canvas = await renderTreeSharePoster({
        treeCanvas: meta.treeCanvas ?? tree.captureTree?.(),
        greeting: meta.greeting ?? tree.greeting,
        blessing: meta.blessing ?? tree.blessing,
        sharerName: meta.sharerName ?? loadSharerName(),
        themeId: meta.themeId ?? tree.themeId,
        photoCount: meta.photoCount ?? tree.photos.length,
        shareUrl: url,
      });
      const mobile = isMobileDevice();
      const mimeType = mobile ? 'image/jpeg' : 'image/png';
      const quality = mobile ? 0.95 : undefined;
      const filename = mobile ? '星河圣诞树分享海报.jpg' : '星河圣诞树分享海报.png';

      const image = element('img', '', 'tree-share-poster');
      image.src = canvas.toDataURL(mimeType, quality);
      image.alt = '星河圣诞树分享海报';

      const posterBlob = await canvasToBlob(canvas, mimeType, quality);
      const posterFile =
        posterBlob && typeof File !== 'undefined'
          ? new File([posterBlob], filename, { type: mimeType })
          : null;
      const mobileCanShare = mobile && canShareImageFile(posterFile);
      const saveLabel = !mobile ? '保存海报' : mobileCanShare ? '保存到相册' : '长按海报存相册';

      const saveBtn = button(saveLabel, async () => {
        const result = await savePosterImage({
          blob: posterBlob,
          file: posterFile,
          filename,
          mobile,
        });
        this.status.textContent = result.message;
        if (result.outcome === 'long-press') {
          image.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        }
      }, 'tool-btn active');

      note.after(image);
      actions.prepend(saveBtn);
      if (mobile) {
        note.textContent = mobileCanShare
          ? '点击「保存到相册」后在系统弹窗中选择「存储图像」，或长按海报保存为照片。'
          : '请直接长按上方海报照片，选择「保存到相册 / 存储到照片」。';
        this.status.textContent = mobileCanShare
          ? '海报照片已生成，点击「保存到相册」或长按图片即可存入相册。'
          : '海报照片已生成，请长按上方图片保存到相册。';
      } else {
        this.status.textContent = '分享海报已生成，保存后发给好友扫码即可观赏。';
      }
    } catch {
      this.status.textContent = '海报生成失败，仍可复制下方链接分享。';
    }
  }

  async manage() {
    const identity = treeShareIdentity();
    if (!identity) {
      this.status.textContent = '此浏览器还没有可管理的分享。';
      return;
    }
    this.status.textContent = '正在读取分享记录…';
    this.closeButton.disabled = true;
    try {
      const result = await requestTreeShare({ action: 'list', ...identity });
      const list = element('div', '', 'tree-share-history');
      const actions = element('div', '', 'photo-modal-actions');
      const update = async (action, shareId) => {
        if (action === 'revoke' && !window.confirm('撤销这份分享或草稿？原二维码将失效。')) return;
        [...list.querySelectorAll('button'), ...actions.querySelectorAll('button')]
          .forEach((node) => { node.disabled = true; });
        this.closeButton.disabled = true;
        try {
          await requestTreeShare({ action, ...identity, shareId });
          await this.manage();
        } catch (error) {
          this.status.textContent = error.message;
          [...list.querySelectorAll('button'), ...actions.querySelectorAll('button')]
            .forEach((node) => { node.disabled = false; });
        } finally {
          this.closeButton.disabled = false;
        }
      };
      for (const share of result.shares) {
        const row = element('section', '', 'tree-share-history-row');
        const rowActions = element('div', '', 'photo-modal-actions');
        const published = share.kind === 'published';
        row.append(element('strong', share.greeting), element('p',
          (published ? '已发布' : '上传草稿') + ' · ' + share.photoCount + ' 张 · ' +
          new Date(share.updatedAt).toLocaleString(), 'photo-modal-tip'));
        if (published) {
          rowActions.append(button('查看海报', () => this.showLink(share.shareId, {
            greeting: share.greeting,
            themeId: share.themeId,
            photoCount: share.photoCount,
          })));
        }
        rowActions.append(button(published ? '撤销分享' : '删除草稿',
          () => update('revoke', share.shareId)));
        row.append(rowActions);
        list.append(row);
      }
      if (result.cleanupPending) {
        actions.append(button('重试清理', () => update('retry-cleanup')));
      }
      this.content.replaceChildren(list, actions);
      this.status.textContent = result.shares.length ? '' : '此浏览器没有可管理的分享。';
    } catch (error) {
      this.status.textContent = error.message;
    } finally {
      this.closeButton.disabled = false;
    }
  }
}
