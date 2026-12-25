/**
 * 真实录音音轨播放器（用于《Lover》这类人声原版）
 *
 * - 用 HTMLAudioElement 播放，靠 Range 分段拉取（iOS Safari 必需）
 * - 自动播放策略：先尝试「有声」自动播放；被浏览器拦截时退回「静音」播放，
 *   等用户第一次交互再取消静音 —— 这样进页面就能听到/看到进度条走到
 * - 歌词：从 lrclib.net 取带时间轴的英文歌词，逐句同步
 */

const LRC_API = 'https://lrclib.net/api';
const OVH_API = 'https://api.lyrics.ovh/v1';

function parseLRC(text) {
  const out = [];
  for (const ln of String(text || '').split(/\r?\n/)) {
    const tags = [...ln.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const content = ln.replace(/\[[^\]]*\]/g, '').trim();
    if (!content) continue;
    for (const t of tags) out.push({ time: Number(t[1]) * 60 + Number(t[2]), text: content });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** 纯文本歌词 → 均匀时间轴 */
function toPlain(text, step = 4.5) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.map((t, i) => ({ time: i * step, text: t }));
}

export class FileTrackPlayer {
  constructor(options = {}) {
    this.onLyric = options.onLyric || (() => {});
    this.onLyricSource = options.onLyricSource || (() => {});
    this.onState = options.onState || (() => {});
    this.onMissing = options.onMissing || (() => {});

    /* 用 <video> 而不是 <audio> 来承载音频：
       浏览器的自动播放策略对静音 <video> 更宽松，能实现「一打开时间轴就走」 */
    this.el = document.createElement('video');
    this.el.preload = 'auto';
    this.el.loop = true;
    this.el.playsInline = true;
    this.el.setAttribute('playsinline', '');
    this.el.setAttribute('webkit-playsinline', '');
    this.el.setAttribute('muted', '');
    this.el.muted = true;
    this.el.setAttribute('data-role', 'lover-track');
    this.el.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
    if (typeof document !== 'undefined' && document.body) {
      try { document.body.appendChild(this.el); } catch {}
    }

    this.lyrics = [];
    this.lyricIndex = -2;
    this.muted = true;
    this.baseVolume = 0.92;
    this.ducked = false;
    this.track = null;
    this._raf = 0;
    this._lyricToken = 0;
    this._blobUrls = new Map();
    this._sourcePromises = new Map();
    this._playPromise = null;
    this._wantSound = false;

    this._onCanPlay = () => {
      if (!this.el?.src || !this.el.paused || !this.el.muted) return;
      this.el.play().catch(() => {});
    };
    this.el.addEventListener('canplay', this._onCanPlay);
    for (const eventName of ['playing', 'pause', 'ended', 'error']) {
      this.el.addEventListener(eventName, () => this.onState(this.playing));
    }
  }

  get playing() {
    return Boolean(this.el && !this.el.paused && !this.el.ended && this.el.readyState > 0);
  }

  get currentTime() {
    return this.el ? this.el.currentTime : 0;
  }

  /**
   * 把音频下载成 Blob 再用 blob: 地址播放。
   * 这样不依赖服务端的 Range 分段支持（Cloudflare Pages 直接上传会忽略 Range），
   * iOS Safari 也能正常起播、循环和拖动进度。
   */
  _resolveSource(file) {
    if (this._blobUrls.has(file)) return Promise.resolve(this._blobUrls.get(file));
    if (this._sourcePromises.has(file)) return this._sourcePromises.get(file);

    const promise = (async () => {
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetch(file);
          if (!response.ok) throw new Error(`音频加载失败 (${response.status})`);
          const type = (response.headers?.get?.('content-type') || '').toLowerCase();
          if (type.includes('text/html')) throw new Error('音频地址返回了网页内容');
          const blob = await response.blob();
          if (!blob.size || blob.size < 1024) throw new Error('音频文件为空');
          const url = URL.createObjectURL(blob);
          this._blobUrls.set(file, url);
          return url;
        } catch (err) {
          lastError = err;
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 450));
        }
      }
      throw lastError;
    })();

    this._sourcePromises.set(file, promise);
    return promise.finally(() => this._sourcePromises.delete(file));
  }

  /** 提前下载当前曲目，进入页面 / 输密码时就已经准备好 */
  preload(track) {
    if (!track?.file) return;
    this._resolveSource(track.file).catch(() => {});
  }

  async load(track) {
    if (!track?.file) return false;

    const token = ++this._lyricToken;
    this.track = track;
    this.lyrics = [];
    this.lyricIndex = -2;
    this.onLyric(track.title || track.name || '');

    let url;
    try {
      url = await this._resolveSource(track.file);
    } catch {
      if (token === this._lyricToken) this.onMissing(track);
      return false;
    }
    if (token !== this._lyricToken) return false;

    if (this.el.src !== url) {
      this.el.src = url;
      this.el.loop = true;
      this.el.volume = this.baseVolume;
      this.el.muted = true;
      this.muted = true;
      try {
        this.el.load();
      } catch {}
    } else {
      this.el.loop = true;
    }
    this._tick();
    this._loadLyrics(track, token);
    return true;
  }

  _whenReady(timeout = 4000) {
    if (this.el.readyState >= 3) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => resolve();
      this.el.addEventListener('canplay', done, { once: true });
      this.el.addEventListener('loadeddata', done, { once: true });
      this.el.addEventListener('error', done, { once: true });
      setTimeout(done, timeout);
    });
  }

  async play() {
    if (!this.el?.src) return false;
    if (this._playPromise) return this._playPromise;
    this._playPromise = this._playInternal().finally(() => {
      this._playPromise = null;
    });
    return this._playPromise;
  }

  /**
   * 播放策略：
   *  1) 先尝试有声播放（已交互过时直接出声）
   *  2) 被策略拦截 → 静音播放（iOS 允许静音自动播放），等首次交互再开声
   */
  async _playInternal() {
    /* 已经在静音播放：只尝试开声，失败则保持静音继续走时间轴 */
    if (this.playing && !this.el.muted) {
      this.muted = false;
      this.onState(true);
      return true;
    }

    this.el.muted = false;
    this.muted = false;
    this.el.volume = this.baseVolume;
    try {
      await this.el.play();
      this.onState(true);
      return true;
    } catch {
      /* 有声播放被拦截，继续走静音兜底 */
    }

    this.el.muted = true;
    this.muted = true;
    try {
      await this.el.play();
      this.onState(true);
      return true;
    } catch {
      await this._whenReady(6000);
      try {
        await this.el.play();
        this.onState(true);
        return true;
      } catch {
        this.onState(false);
        return false;
      }
    }
  }

  pause() {
    if (!this.el) return;
    this.el.pause();
    this.onState(false);
  }

  /** 首次用户交互时：把静音播放恢复成有声 */
  unmuteIfNeeded() {
    if (!this.el) return false;
    this._wantSound = true;
    if (!this.el.src) return false;
    this.el.muted = false;
    this.muted = false;
    this.el.volume = this.baseVolume;
    const p = this.el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        this.el.muted = true;
        this.muted = true;
      });
      this.onState(!this.el.paused);
      return true;
    }
    this.onState(!this.el.paused);
    return !this.el.paused;
  }

  setVolume(v) {
    this.baseVolume = Math.max(0, Math.min(1, v));
    if (this.el && !this.ducked) this.el.volume = this.baseVolume;
  }

  /** 烟花时把音乐压低 */
  duck(durationSec = 2.4) {
    if (!this.el) return;
    this.ducked = true;
    this.el.volume = this.baseVolume * 0.48;
    clearTimeout(this._duckTimer);
    this._duckTimer = setTimeout(() => {
      this.ducked = false;
      if (this.el) this.el.volume = this.baseVolume;
    }, durationSec * 1000);
  }

  setLyrics(list) {
    this.lyrics = Array.isArray(list) ? list : [];
    this.lyricIndex = -2;
    this.onLyric(this.track?.title || '');
  }

  async _loadLyrics(track, token) {
    const q = (s) => encodeURIComponent(s || '');
    const artist = track.artist || '';
    const title = track.title || track.name || '';
    const album = track.album || '';
    const urls = [];
    if (artist && album) {
      urls.push(`${LRC_API}/get?artist_name=${q(artist)}&track_name=${q(title)}&album_name=${q(album)}`);
    }
    if (artist) urls.push(`${LRC_API}/get?artist_name=${q(artist)}&track_name=${q(title)}`);
    urls.push(`${LRC_API}/search?track_name=${q(title)}${artist ? `&artist_name=${q(artist)}` : ''}`);

    for (const url of urls) {
      if (token !== this._lyricToken) return;
      try {
        const r = await fetch(url);
        if (!r.ok) continue;
        const j = await r.json();
        const arr = Array.isArray(j) ? j : [j];
        for (const item of arr) {
          if (!item) continue;
          if (item.syncedLyrics) {
            const parsed = parseLRC(item.syncedLyrics);
            if (parsed.length) {
              this.setLyrics(parsed);
              this.onLyricSource('LRCLIB · 逐句同步');
              return;
            }
          }
          if (item.plainLyrics) {
            const parsed = toPlain(item.plainLyrics);
            if (parsed.length) {
              this.setLyrics(parsed);
              this.onLyricSource('LRCLIB · 逐句');
              return;
            }
          }
        }
      } catch {}
    }

    if (token !== this._lyricToken) return;
    try {
      const r = await fetch(`${OVH_API}/${q(artist || 'Taylor Swift')}/${q(title)}`);
      if (r.ok) {
        const j = await r.json();
        if (j?.lyrics) {
          const parsed = toPlain(j.lyrics);
          if (parsed.length) {
            this.setLyrics(parsed);
            this.onLyricSource('lyrics.ovh · 逐句');
            return;
          }
        }
      }
    } catch {}
    this.onLyricSource('');
  }

  _tick() {
    cancelAnimationFrame(this._raf);
    const step = () => {
      this._raf = requestAnimationFrame(step);
      if (!this.lyrics.length) return;
      const t = this.currentTime;
      let idx = -1;
      for (let i = 0; i < this.lyrics.length; i++) {
        if (this.lyrics[i].time <= t + 0.05) idx = i;
        else break;
      }
      if (idx !== this.lyricIndex) {
        this.lyricIndex = idx;
        /* 第一句之前显示歌名，之后显示当前歌词 */
        this.onLyric(idx >= 0 ? this.lyrics[idx].text : (this.track?.title || ''));
      }
    };
    this._raf = requestAnimationFrame(step);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    if (this._onCanPlay) this.el.removeEventListener('canplay', this._onCanPlay);
    clearTimeout(this._duckTimer);
    for (const url of this._blobUrls.values()) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    this._blobUrls.clear();
    try {
      this.el.pause();
      this.el.removeAttribute('src');
      this.el.load();
    } catch {}
  }
}
