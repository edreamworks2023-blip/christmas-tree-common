import { THEMES, THEME_ORDER } from '../config/themes.js';
import { normalizeImageFile } from '../storage/PhotoStore.js';
import { MAX_SHARE_PHOTOS, treeShareUrl } from '../storage/TreeShare.js';
import { TreeShareDialog } from './TreeShareDialog.js';
import { BlessingFinale } from './BlessingFinale.js';
import {
  getFullscreenElement,
  isFullscreenSupported,
  enterFullscreen,
  exitFullscreen,
} from './MobileLandscape.js';

const GREETING_STORAGE_KEY = 'galaxy_tree_greeting';
const DEFAULT_GREETING = 'Merry Christmas';

/* 烟花秀中央的固定文字 */
const FIREWORK_FINALE = { sender: '', fireworkText: '圣诞快乐', lines: [] };

export class Controls {
  constructor({ experience, photoStore, sharedTree, sound = null, onOpeningPlaybackChange }) {
    this.experience = experience;
    this.photoStore = photoStore;
    this.sound = sound;
    this.shared = Boolean(sharedTree);
    this.openingPlaying = false;
    this.onOpeningPlaybackChange = onOpeningPlaybackChange;

    this.greetingEl = document.getElementById('greeting');
    this.btnRotate = document.getElementById('btn-rotate');
    this.btnReplay = document.getElementById('btn-replay');
    this.btnMode = document.getElementById('btn-mode');
    this.btnPhotoFireworks = document.getElementById('btn-photo-fireworks');
    this.btnSlice = document.getElementById('btn-slice');
    this.modeLabel = document.getElementById('mode-label');
    this.themeGroup = document.getElementById('theme-group');
    this.selectQuality = document.getElementById('select-quality');
    this.btnPhotos = document.getElementById('btn-photos');
    this.photoBadge = document.getElementById('photo-badge');
    this.btnReset = document.getElementById('btn-reset');
    this.btnFull = document.getElementById('btn-full');
    this.btnToolbarHide = document.getElementById('btn-toolbar-hide');
    this.btnToolbarShow = document.getElementById('btn-toolbar-show');
    this.btnSound = document.getElementById('btn-sound');
    this.btnMusicNext = document.getElementById('btn-music-next');
    this.btnNextTrack = document.getElementById('btn-next-track');
    this.toolbarHidden = false;

    this.photoInput = document.getElementById('photo-input');
    this.photoModal = document.getElementById('photo-modal');
    this.photoModalTitle = document.getElementById('photo-modal-title');
    this.photoModalStatus = document.getElementById('photo-modal-status');
    this.btnPhotoClose = document.getElementById('btn-photo-close');
    this.btnPhotoUpload = document.getElementById('btn-photo-upload');
    this.btnPhotoClear = document.getElementById('btn-photo-clear');
    this.photoGrid = document.getElementById('photo-grid');

    this.statusEl = document.getElementById('status');
    this.hintEl = document.getElementById('hint');

    this.finale = new BlessingFinale(
      document.getElementById('blessing-finale'),
      () => this.experience.targetTheme,
      (type, detail) => this.sound?.playFireworkEvent(type, detail)
    );
    this.plainFireworksActive = false;

    this.themeButtons = new Map();
    this.editingGreeting = false;
    this.savedGreeting = (sharedTree ? sharedTree.greeting : localStorage.getItem(GREETING_STORAGE_KEY)) || DEFAULT_GREETING;

    this._initGreeting();
    this._initThemeDots();
    this._initHintText();
    this._bindEvents();
    this.applyThemeUI(this.experience.themeId);
    this.syncRotateUI();
    this.syncModeUI();
    this.syncFullscreenUI();
    this.syncSoundUI();
    this.sound?.setOnChange?.(() => this.syncSoundUI());
    if (sharedTree) {
      document.body.classList.add('shared-mode');
      this.experience.setTheme(sharedTree.themeId);
      this.applyThemeUI(this.experience.themeId);
      this.greetingEl.removeAttribute('title');
      this.greetingEl.removeAttribute('aria-label');
      document.getElementById('photo-edit-actions').classList.add('hidden');
      const makeTree = document.getElementById('make-own-tree');
      makeTree.href = treeShareUrl();
      makeTree.classList.remove('hidden');
      for (const photo of sharedTree.photos) {
        this.experience.photoWall.addPhoto({ id: photo.id, dataUrl: photo.url });
      }
      this.refreshPhotoUI();
    } else {
      this.storedPhotosReady = this._loadStoredPhotos();
      new TreeShareDialog(() => ({
        greeting: this.savedGreeting,
        themeId: this.experience.themeId,
        photos: this.experience.photoWall.items.map((photo) => photo.dataUrl),
        captureTree: () => this.experience.captureTreePosterFrame(),
      }));
    }

    this.setToolbarHidden(true);
  }

  cancelIntroPoetry() {
    if (!this.plainFireworksActive) this.finale.cancel();
    if (!this.experience.fireworkCountdown) this.experience.cancelCountdown();
    this._setOpeningPlaying(false);
  }

  _setOpeningPlaying(playing) {
    if (Boolean(this.openingPlaying) === playing) return;
    this.openingPlaying = playing;
    this.onOpeningPlaybackChange?.();
  }

  _initGreeting() {
    this.greetingEl.textContent = this.savedGreeting;
  }

  _initThemeDots() {
    this.themeGroup.innerHTML = '';
    for (const id of THEME_ORDER) {
      const theme = THEMES[id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-dot';
      btn.style.background = theme.swatch;
      btn.title = theme.name;
      btn.setAttribute('aria-label', `切换${theme.name}主题`);
      btn.dataset.themeId = id;
      btn.addEventListener('click', () => {
        this.experience.setTheme(id);
        this.applyThemeUI(id);
        this.sound?.playSfx('theme');
      });
      this.themeGroup.appendChild(btn);
      this.themeButtons.set(id, btn);
    }
  }

  _initHintText() {
    this._hintTipTimer = 0;
    this._autoplayHintActive = false;
    this._updateHintText = () => {
      this.viewportW = this.experience.canvas.clientWidth || window.innerWidth;
      this.viewportH = this.experience.canvas.clientHeight || window.innerHeight;
      if (!this.hintEl || this.hintEl.classList.contains('is-toast')) return;
      const compact = this.experience.mobile || this.viewportW <= 820;
      if (compact) {
        this.hintEl.textContent = this.shared
          ? '单指旋转 · 双指缩放 · 点击撒星光/照片'
          : '单指旋转 · 双指缩放 · 点击撒星光';
      } else {
        this.hintEl.textContent =
          '拖拽旋转 · 滚轮缩放 · 点击撒星光/照片 · G 抓照片 · Space 暂停 · X 星云';
      }
    };
    this._updateHintText();
    window.addEventListener('resize', this._updateHintText);
  }

  _showToast(message, durationMs = 2600) {
    if (!this.hintEl || !message) return;
    clearTimeout(this._hintTipTimer);
    this._autoplayHintActive = false;
    this.hintEl.textContent = message;
    this.hintEl.classList.add('is-toast');
    this._hintTipTimer = setTimeout(() => {
      this._autoplayHintActive = false;
      this.hintEl.classList.remove('is-toast');
      this._updateHintText?.();
    }, durationMs);
  }

  showAutoplayHint() {
    if (!this.sound?.isPendingUnlock) return;
    this._showToast('音乐已默认开启 · 点击任意处开始播放', 4200);
    this._autoplayHintActive = true;
  }

  _showFullscreenFallbackTip() {
    const ua = navigator?.userAgent || '';
    const message = /MicroMessenger/i.test(ua)
      ? '微信内不支持网页全屏，请点右上角「···」用浏览器打开'
      : /iPhone|iPod/i.test(ua)
        ? 'iPhone 浏览器不支持按钮全屏，可「添加到主屏幕」或隐藏工具栏'
        : '当前浏览器不支持网页全屏';
    this._showToast(message, 4500);
  }

  applyThemeUI(themeId) {
    const theme = THEMES[themeId];
    if (!theme) return;
    const root = document.documentElement.style;
    root.setProperty('--accent', theme.accent);
    root.setProperty('--accent-soft', theme.accentSoft);
    root.setProperty('--greeting-color', theme.textColor);
    root.setProperty('--greeting-shadow', theme.textShadow);

    for (const [id, btn] of this.themeButtons) {
      btn.classList.toggle('active', id === themeId);
    }
  }

  syncRotateUI() {
    const auto = this.experience.autoRotate;
    this.btnRotate.textContent = auto ? '❚❚' : '▶';
    this.btnRotate.setAttribute('aria-label', auto ? '暂停自动旋转' : '继续自动旋转');
  }

  syncModeUI() {
    const isScatter = this.experience.mode === 'SCATTER';
    const isFocus = this.experience.mode === 'FOCUS';
    const hideGreeting = isScatter || isFocus;
    this._syncGreetingVisibility();
    if (hideGreeting && this.openingPlaying) {
      this.cancelIntroPoetry();
    }
    this.modeLabel.textContent = isScatter ? '聚合成树' : '星云散开';
    this.btnMode.classList.toggle('active', hideGreeting);
  }

  _syncGreetingVisibility() {
    const hidden = this.experience.mode !== 'TREE' || this.experience.photoFireworks.hasPhotos;
    if (hidden && this.editingGreeting) this._finishEditGreeting(true);
    this.greetingEl.inert = hidden;
    this.greetingEl.classList.toggle('greeting-hidden', hidden);
  }

  updateStatus({ count, ms, mode, theme, fps }) {
    const modeText =
      mode === 'SCATTER' ? '星云态' : mode === 'FOCUS' ? '照片聚焦' : '圣诞树';
    const fpsPart = fps ? ` · ${fps} FPS` : '';
    const timePart = ms !== undefined ? ` · ${ms} ms` : '';
    this.statusEl.textContent = `${count.toLocaleString()} 粒子 · ${theme} · ${modeText}${fpsPart}${timePart}`;
  }

  syncPhotoFireworksUI(playing, failed) {
    this.btnPhotoFireworks.classList.toggle('active', playing);
    this.btnPhotoFireworks.setAttribute('aria-pressed', String(playing));
    this.btnPhotoFireworks.textContent = playing ? '停止烟花' : '烟花秀';
    this._syncGreetingVisibility();
    if (!playing && this.plainFireworksActive) {
      this.plainFireworksActive = false;
      this.finale.cancel();
    }
    if (failed) {
      this.openPhotoModal();
      this._setPhotoModalStatus('这些照片暂时无法读取，烟花秀没有播放。');
    }
  }

  playFireworksWithoutPhotos(complete) {
    this.plainFireworksActive = true;
    this.finale.play(FIREWORK_FINALE, complete, { standalone: true });
  }

  async _loadStoredPhotos() {
    if (!this.photoStore) return;
    await this.photoStore.init();
    const list = await this.photoStore.getAll();
    for (const item of list) {
      this.experience.photoWall.addPhoto({ id: item.id, dataUrl: item.url });
    }
    this.refreshPhotoUI();
  }

  _setPhotoModalStatus(message) {
    if (!this.photoModalStatus) return;
    this.photoModalStatus.textContent = message || '';
    this.photoModalStatus.classList.toggle('hidden', !message);
  }

  refreshPhotoUI() {
    const items = this.experience.photoWall.items;
    const count = items.length;
    this.photoBadge.textContent = String(count);
    this.photoBadge.classList.toggle('hidden', count === 0);

    if (this.photoModalTitle) {
      this.photoModalTitle.textContent = this.shared
        ? '星河照片挂件'
        : `星河照片挂件（${count} / ${MAX_SHARE_PHOTOS}）`;
    }
    if (!this.shared) {
      if (this.btnPhotoUpload) {
        this.btnPhotoUpload.disabled = count >= MAX_SHARE_PHOTOS;
      }
      if (count >= MAX_SHARE_PHOTOS && !this.photoModalStatus?.textContent) {
        this._setPhotoModalStatus(
          `每位用户最多上传 ${MAX_SHARE_PHOTOS} 张照片，如需更换请先删除已有照片。`
        );
      } else if (
        count < MAX_SHARE_PHOTOS &&
        this.photoModalStatus?.textContent?.includes('如需更换请先删除')
      ) {
        this._setPhotoModalStatus('');
      }
    }

    this.photoGrid.innerHTML = '';
    if (!count) {
      const empty = document.createElement('div');
      empty.className = 'photo-empty';
      empty.textContent = '暂无挂件照片，点击「上传照片」即可添加到圣诞树。';
      this.photoGrid.appendChild(empty);
      return;
    }

    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'photo-thumb-card';
      card.title = '点击在 3D 场景中聚焦观赏';

      const img = document.createElement('img');
      img.src = item.dataUrl;
      img.alt = '照片挂件';

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'photo-thumb-del';
      del.textContent = '×';
      del.title = '删除照片';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.photoStore?.remove(item.id);
        this.experience.photoWall.removePhoto(item.id);
        if (this.experience.focusedPhotoId === item.id) {
          this.experience.exitFocus();
        }
        this.refreshPhotoUI();
      });

      card.addEventListener('click', () => {
        if (!this.experience.photoWall.visible) {
          this.experience.photoWall.setVisible(true);
        }
        this.closePhotoModal();
        this.experience.focusPhoto(item.id);
        this.syncModeUI();
      });

      card.appendChild(img);
      if (!this.shared) card.appendChild(del);
      this.photoGrid.appendChild(card);
    }
  }

  openPhotoModal() {
    this._setPhotoModalStatus('');
    this.refreshPhotoUI();
    this.photoModal.classList.remove('hidden');
  }

  closePhotoModal() {
    this.photoModal.classList.add('hidden');
  }

  _beginEditGreeting() {
    if (this.shared || this.editingGreeting) return;
    this.editingGreeting = true;
    this.savedGreeting = this.greetingEl.textContent.trim() || DEFAULT_GREETING;
    this.greetingEl.contentEditable = 'true';
    this.greetingEl.focus();

    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(this.greetingEl);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  _finishEditGreeting(save) {
    if (!this.editingGreeting) return;
    this.editingGreeting = false;
    this.greetingEl.contentEditable = 'false';

    if (save) {
      const next = this.greetingEl.textContent.replace(/\s+/g, ' ').trim();
      this.savedGreeting = next || DEFAULT_GREETING;
      this.greetingEl.textContent = this.savedGreeting;
      localStorage.setItem(GREETING_STORAGE_KEY, this.savedGreeting);
    } else {
      this.greetingEl.textContent = this.savedGreeting;
    }
  }

  syncFullscreenUI() {
    if (!this.btnFull) return;
    const active = Boolean(getFullscreenElement());
    this.btnFull.classList.toggle('active', active);
    this.btnFull.textContent = active ? '退出全屏' : '全屏';
    this.btnFull.setAttribute('aria-label', active ? '退出全屏' : '切换全屏');
  }

  syncSoundUI() {
    const playing = Boolean(this.sound?.isPlaying);
    const pending = Boolean(this.sound?.isPendingUnlock);
    const on = playing || pending;
    const trackName = this.sound?.currentTrack?.name || '';
    if (this.btnSound) {
      this.btnSound.classList.toggle('active', playing);
      this.btnSound.classList.toggle('pending', pending);
      this.btnSound.setAttribute('aria-pressed', String(on));
      this.btnSound.setAttribute(
        'aria-label',
        playing ? '关闭音乐与音效' : pending ? '音乐已默认开启，点击开始播放' : '开启音乐与音效'
      );
      this.btnSound.title = pending
        ? `音乐已默认开启，点击开始播放${trackName ? ` · ${trackName}` : ''} (M)`
        : `${playing ? '关闭' : '开启'}音乐与音效${trackName ? ` · ${trackName}` : ''} (M)`;
    }
    if (playing && this._autoplayHintActive && this.hintEl?.classList.contains('is-toast')) {
      this._autoplayHintActive = false;
      clearTimeout(this._hintTipTimer);
      this.hintEl.classList.remove('is-toast');
      this._updateHintText?.();
    }
    if (this.btnMusicNext) {
      this.btnMusicNext.title = `切换内置曲目${trackName ? `：${trackName}` : ''} (N)`;
    }
  }

  async _switchTrack() {
    const track = await this.sound?.nextTrack();
    if (track?.name) this._showToast(`正在播放：${track.name}`);
  }

  _toggleFullscreen() {
    if (getFullscreenElement()) {
      exitFullscreen();
      return;
    }
    if (!isFullscreenSupported()) {
      this._showFullscreenFallbackTip();
      return;
    }
    enterFullscreen().then((ok) => {
      if (!ok) this._showFullscreenFallbackTip();
    });
  }

  setToolbarHidden(hidden) {
    const toolbar = this.btnToolbarHide.closest('.toolbar');
    const moveFocus = hidden ? toolbar.contains(document.activeElement) : document.activeElement === this.btnToolbarShow;
    this.toolbarHidden = Boolean(hidden);
    toolbar.inert = this.toolbarHidden;
    document.body.classList.toggle('toolbar-hidden', this.toolbarHidden);
    this.btnToolbarShow.classList.toggle('hidden', !this.toolbarHidden);
    if (moveFocus) (hidden ? this.btnToolbarShow : this.btnRotate).focus({ preventScroll: true });
  }

  startFireworks() {
    if (this.experience.photoFireworks.playing || !this.experience.startPhotoFireworks()) return;
    this.cancelIntroPoetry();
    if (this.experience.mobile || this.viewportW <= 820) this.setToolbarHidden(true);
  }

  _bindEvents() {
    this.btnRotate.addEventListener('click', () => {
      this.experience.setAutoRotate(!this.experience.autoRotate);
      this.syncRotateUI();
    });

    this.btnSlice?.addEventListener('click', () => {
      this.experience.treeParticles.slice?.();
      this._showToast('光刃切割 ✦', 1600);
    });
    this.btnReplay?.addEventListener('click', () => {
      this.experience.replayIntro();
      this.syncModeUI();
    });

    this.btnMode.addEventListener('click', () => {
      const nextMode = this.experience.mode === 'TREE' ? 'SCATTER' : 'TREE';
      this.experience.setMode(nextMode);
      this.syncModeUI();
      this.sound?.playSfx(nextMode === 'SCATTER' ? 'explode' : 'gather');
    });
    this.btnPhotoFireworks.addEventListener('click', () => {
      if (this.experience.photoFireworks.playing) {
        this.experience.photoFireworks.stop();
        return;
      }
      this.startFireworks();
    });

    this.selectQuality.addEventListener('change', (e) => {
      this.experience.setQuality(e.target.value);
    });

    this.btnPhotos?.addEventListener('click', () => this.openPhotoModal());
    this.btnPhotoClose?.addEventListener('click', () => this.closePhotoModal());
    this.photoModal?.addEventListener('click', (e) => {
      if (e.target === this.photoModal) this.closePhotoModal();
    });

    this.btnPhotoUpload?.addEventListener('click', () => this.photoInput.click());
    this.photoInput?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      const remaining = Math.max(0, MAX_SHARE_PHOTOS - this.experience.photoWall.items.length);
      if (remaining <= 0) {
        this._setPhotoModalStatus(
          `每位用户最多上传 ${MAX_SHARE_PHOTOS} 张照片，请先删除部分照片后再上传。`
        );
        this.refreshPhotoUI();
        return;
      }
      const accepted = files.slice(0, remaining);
      const skipped = files.length - accepted.length;
      let added = 0;
      for (const file of accepted) {
        if (this.experience.photoWall.items.length >= MAX_SHARE_PHOTOS) break;
        try {
          const normalized = await normalizeImageFile(file);
          const item = {
            id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            ...normalized,
          };
          await this.photoStore?.add(item);
          this.experience.photoWall.addPhoto(item);
          added++;
        } catch (err) {
          console.warn('Upload photo skipped:', err);
        }
      }
      if (skipped > 0) {
        this._setPhotoModalStatus(
          `每位用户最多上传 ${MAX_SHARE_PHOTOS} 张照片，已添加前 ${added} 张（超出 ${skipped} 张未导入）。`
        );
      } else {
        this._setPhotoModalStatus('');
      }
      if (!this.experience.photoWall.visible) {
        this.experience.photoWall.setVisible(true);
      }
      this.refreshPhotoUI();
    });

    this.btnPhotoClear?.addEventListener('click', async () => {
      await this.photoStore?.clear();
      this.experience.photoWall.clear();
      if (this.experience.mode === 'FOCUS') {
        this.experience.exitFocus();
      }
      this._setPhotoModalStatus('');
      this.refreshPhotoUI();
    });

    this.btnReset.addEventListener('click', () => {
      const prevMode = this.experience.mode;
      this.experience.resetView();
      this.syncModeUI();
      if (prevMode !== 'TREE') this.sound?.playSfx('gather');
    });

    this.btnFull.addEventListener('click', () => this._toggleFullscreen());
    document.addEventListener('fullscreenchange', () => this.syncFullscreenUI());
    document.addEventListener('webkitfullscreenchange', () => this.syncFullscreenUI());
    this.btnToolbarHide?.addEventListener('click', () => this.setToolbarHidden(true));
    this.btnToolbarShow?.addEventListener('click', () => this.setToolbarHidden(false));
    this.btnSound?.addEventListener('click', () => this.sound?.toggle());
    this.btnMusicNext?.addEventListener('click', () => this._switchTrack());
    this.btnNextTrack?.addEventListener('click', () => this._switchTrack());

    this.greetingEl.addEventListener('click', () => this._beginEditGreeting());
    this.greetingEl.addEventListener('blur', () => this._finishEditGreeting(true));
    this.greetingEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._finishEditGreeting(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._finishEditGreeting(false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (document.body.classList.contains('gate-locked')) return;
      if (this.editingGreeting || document.getElementById('tree-share-dialog').open) return;
      if (e.key === 'Escape') {
        if (!this.photoModal.classList.contains('hidden')) {
          this.closePhotoModal();
          return;
        }
        if (this.experience.photoFireworks.playing) {
          this.experience.photoFireworks.stop();
          return;
        }
        if (this.experience.mode === 'FOCUS') {
          this.experience.exitFocus();
          this.syncModeUI();
        }
        return;
      }
      const tag = document.activeElement?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;

      const k = e.key.toLowerCase();
      if (e.code === 'Space') {
        if (tag === 'BUTTON' && document.activeElement.matches(':focus-visible')) return;
        e.preventDefault();
        this.experience.setAutoRotate(!this.experience.autoRotate);
        this.syncRotateUI();
      } else if (k === 'x' || k === '2') {
        const nextMode = this.experience.mode === 'TREE' ? 'SCATTER' : 'TREE';
        this.experience.setMode(nextMode);
        this.syncModeUI();
        this.sound?.playSfx(nextMode === 'SCATTER' ? 'explode' : 'gather');
      } else if (k === 't' || k === '1') {
        const prevMode = this.experience.mode;
        this.experience.setMode('TREE');
        this.syncModeUI();
        if (prevMode !== 'TREE') this.sound?.playSfx('gather');
      } else if (k === 'r') {
        const prevMode = this.experience.mode;
        this.experience.resetView();
        this.syncModeUI();
        if (prevMode !== 'TREE') this.sound?.playSfx('gather');
      } else if (k === 'i') {
        this.experience.replayIntro();
        this.syncModeUI();
      } else if (k === 'g') {
        if (this.experience.photoWall.hasVisiblePhotos()) {
          this.experience.grabNearestPhoto(0, 0);
          this.syncModeUI();
        } else {
          this.openPhotoModal();
        }
      } else if (k === 'f') {
        this._toggleFullscreen();
      } else if (k === 'h') {
        this.setToolbarHidden(!this.toolbarHidden);
      } else if (k === 'm') {
        this.sound?.toggle();
      } else if (k === 'n') {
        this._switchTrack();
      }
    });
  }
}
