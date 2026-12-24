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
    this.el.setAttribute('autoplay', '');
    this.el.muted = true;
    this.el.setAttribute('data-role', 'lover-track');
    this.el.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
    if (typeof document !== 'undefined' && document.body) {
      try { document.body.appendChild(this.el); } catch {}
    }

    this.lyrics = [];
    this.lyricIndex = -2;
    this.muted = false;
    this.baseVolume = 0.92;
    this.ducked = false;
    this.track = null;
    this._raf = 0;
    this._lyricToken = 0;
  }

  get playing() {
    return Boolean(this.el && !this.el.paused && !this.el.ended && this.el.readyState > 0);
  }

  get currentTime() {
    return this.el ? this.el.currentTime : 0;
  }

  async load(track) {
    if (!track?.file) return false;
    /* 音频文件不存在时优雅降级（换下一首），而不是静默失败 */
    try {
      const head = await fetch(track.file, { method: 'HEAD', cache: 'no-store' });
      if (!head.ok) { this.onMissing(track); return false; }
    } catch {
      this.onMissing(track);
      return false;
    }
    const token = ++this._lyricToken;
    this.track = track;
    this.lyrics = [];
    this.lyricIndex = -2;

    this.el.src = track.file;
    this.el.loop = true;
    this.el.volume = this.baseVolume;
    this.el.muted = true;
    this.muted = true;
    try {
      this.el.load();
    } catch {}

    this.onLyric(track.title || track.name || '');
    /* 媒体就绪后兜底起播（应对 play() 早于加载完成的情况） */
    this._onCanPlay = () => {
      if (this.playing) return;
      if (!this.el.paused) return;
      this.el.play().catch(() => {});
    };
    this.el.addEventListener('canplay', this._onCanPlay);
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

  /**
   * 播放策略：
   *  1) 立刻同步调用 el.play() —— 保住 iOS 的用户手势授权链
   *  2) 被策略拦截 → 静音播放（iOS 允许静音自动播放），等首次交互再开声
   *  3) 音频还没就绪 → 等 canplay 再补一次
   */
  async play() {
    if (!this.el?.src) return false;
    if (this.playing) return true;

    /* 1) 先尝试有声播放（浏览器允许自动播放时直接出声） */
    this.el.muted = false;
    this.muted = false;
    const first = this.el.play();
    if (first && typeof first.then === 'function') {
      try {
        await first;
        this.onState(true);
        return true;
      } catch { /* 继续走静音分支 */ }
    }

    /* 被自动播放策略拦截 → 静音播放 */
    this.el.muted = true;
    this.muted = true;
    await this._whenReady();
    try {
      await this.el.play();
      this.onState(true);
      return true;
    } catch {
      /* 再等一次，媒体彻底就绪后重试 */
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
    if (!this.el || !this.muted) return false;
    this.el.muted = false;
    const p = this.el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        this.el.muted = true;
        this.muted = true;
      });
      return true;
    }
    return false;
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
    try {
      this.el.pause();
      this.el.removeAttribute('src');
      this.el.load();
    } catch {}
  }
}
