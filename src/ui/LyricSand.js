/**
 * 歌词「沙化」消失效果
 *
 * 换句时把当前这句歌词采样成细沙粒子，被风吹散；
 * 新的一句从淡入出现。画在 <canvas> 上，随 .lyric-line 的大小自适应。
 */
export class LyricSand {
  constructor(el) {
    this.el = el;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'lyric-sand';
    this.canvas.setAttribute('aria-hidden', 'true');
    el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.sand = [];
    this.text = '';
    this.appear = 1;
    this.raf = 0;
    this.last = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = 0;
    this.h = 0;
    this.fs = 24;
    this.lines = [];

    this._measure();
    this._onResize = () => this._measure();
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this._measure());
      this.ro.observe(el);
    }
  }

  _styles() {
    const cs = getComputedStyle(this.el);
    const fs = parseFloat(cs.fontSize) || 24;
    const weight = cs.fontWeight || '500';
    const style = cs.fontStyle || 'italic';
    const family = cs.fontFamily || 'Georgia, serif';
    return { fs, font: `${style} ${weight} ${fs}px ${family}`, color: cs.color || '#fffaf0' };
  }

  _measure() {
    const rect = this.el.getBoundingClientRect();
    if (rect.width < 10) return;
    const st = this._styles();
    this.fs = st.fs;
    this.font = st.font;
    this.color = st.color;
    this.w = Math.round(rect.width);
    this.h = Math.round(Math.max(rect.height, st.fs * 1.3 * 2 + 24));
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.lines = this._wrap(this.text);
    this._redraw();
  }

  _wrap(text) {
    if (!text) return [];
    this.ctx.font = this.font;
    const maxW = this.w - 56;
    const words = String(text).split(' ');
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (cur && this.ctx.measureText(test).width > maxW) {
        lines.push(cur);
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  _drawText(ctx, text, alpha) {
    if (!text) return;
    const lines = this._wrap(text);
    ctx.save();
    ctx.font = this.font;
    ctx.fillStyle = this.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;
    const lh = this.fs * 1.3;
    const totalH = lines.length * lh;
    const cy = this.h / 2;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], this.w / 2, cy - totalH / 2 + lh * (i + 0.5));
    }
    ctx.restore();
  }

  /** 把一行文字采样成沙粒 */
  _spawnSand(text) {
    if (!text) return;
    const off = document.createElement('canvas');
    off.width = this.w;
    off.height = this.h;
    const octx = off.getContext('2d');
    if (!octx) return;
    octx.font = this.font;
    octx.fillStyle = this.color;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    const lines = this._wrap(text);
    const lh = this.fs * 1.3;
    const totalH = lines.length * lh;
    const cy = this.h / 2;
    for (let i = 0; i < lines.length; i++) {
      octx.fillText(lines[i], this.w / 2, cy - totalH / 2 + lh * (i + 0.5));
    }
    let data;
    try { data = octx.getImageData(0, 0, this.w, this.h).data; } catch { return; }
    const step = 2;
    for (let y = 0; y < this.h; y += step) {
      for (let x = 0; x < this.w; x += step) {
        const i = (y * this.w + x) * 4;
        if (data[i + 3] > 70) {
          this.sand.push({
            x: x + Math.random() * 1.5,
            y: y + Math.random() * 1.5,
            vx: 26 + Math.random() * 90 + (x / this.w) * 40,   // 往右吹
            vy: -34 + Math.random() * 40,                        // 略微飘起
            seed: Math.random() * 100,
            life: 1,
            decay: 0.55 + Math.random() * 0.55,
            size: 1 + Math.random() * 1.6,
          });
        }
      }
    }
    /* 控制上限：太长的句子也够快 */
    if (this.sand.length > 9000) this.sand.splice(0, this.sand.length - 9000);
  }

  /** 换一句歌词：旧句沙化吹走，新句淡入 */
  setText(text) {
    const next = String(text || '');
    if (next === this.text) return;
    if (this.text) this._spawnSand(this.text);
    this.text = next;
    this.lines = this._wrap(next);
    this.appear = next ? 0 : 1;
    this._loop();
  }

  _loop() {
    if (this.raf) return;
    this.last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.05, (now - this.last) / 1000 || 0.016);
      this.last = now;
      this._update(dt);
      this._redraw();
      const busy = this.sand.length > 0 || this.appear < 1;
      if (busy) {
        this.raf = requestAnimationFrame(step);
      } else {
        this.raf = 0;
      }
    };
    this.raf = requestAnimationFrame(step);
  }

  _update(dt) {
    const t = performance.now() / 1000;
    for (let i = this.sand.length - 1; i >= 0; i--) {
      const p = this.sand[i];
      p.x += (p.vx + Math.sin(t * 4.5 + p.seed) * 26) * dt;
      p.y += (p.vy + Math.cos(t * 3.1 + p.seed * 1.7) * 22 - 10) * dt;
      p.vx *= 1 + dt * 0.6;
      p.life -= dt * p.decay;
      if (p.life <= 0 || p.x > this.w + 20) this.sand.splice(i, 1);
    }
    if (this.appear < 1) this.appear = Math.min(1, this.appear + dt / 0.28);
  }

  _redraw() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);

    if (this.text) {
      this._drawText(ctx, this.text, this.appear);
    }

    /* 沙粒 */
    for (const p of this.sand) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.15));
      ctx.fillStyle = this.color;
      const s = p.size * (0.5 + 0.5 * p.life);
      ctx.fillRect(p.x, p.y, s, s);
    }
    ctx.globalAlpha = 1;
  }
}
