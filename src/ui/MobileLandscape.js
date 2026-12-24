const ROTATED_CLASS = 'landscape-rotated';

export function getFullscreenElement() {
  const doc = globalThis.document;
  return doc?.fullscreenElement || doc?.webkitFullscreenElement || null;
}

export function isFullscreenSupported() {
  const doc = globalThis.document;
  const el = doc?.documentElement;
  if (!el) return false;
  if (doc.fullscreenEnabled === false && doc.webkitFullscreenEnabled !== true) return false;
  return typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function';
}

export async function enterFullscreen() {
  if (getFullscreenElement()) return true;
  if (!isFullscreenSupported()) return false;
  const el = globalThis.document.documentElement;
  try {
    await (typeof el.requestFullscreen === 'function' ? el.requestFullscreen() : el.webkitRequestFullscreen());
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen() {
  if (!getFullscreenElement()) return true;
  const doc = globalThis.document;
  try {
    const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
    if (typeof exit !== 'function') return false;
    await exit.call(doc);
    return true;
  } catch {
    return false;
  }
}

export function setupMobileLandscape(button, toolbarButton, mobile, hideToolbar = () => {}) {
  if (!mobile) return;
  const portrait = window.matchMedia('(orientation: portrait)');
  let enabled = false;
  let entryPosition = portrait.matches ? 'intro' : null;
  let playing = false;
  let controlsHidden = false;
  let fullscreenOwned = false;
  let timer;
  const classes = document.body.classList;
  const sync = () => {
    const rotated = enabled && portrait.matches;
    const isIntroPrompt = entryPosition === 'intro';
    const rotationChanged = classes.contains(ROTATED_CLASS) !== rotated;
    classes.toggle(ROTATED_CLASS, rotated);
    classes.toggle('mobile-playback', playing);
    classes.toggle('playback-controls-hidden', controlsHidden);
    button.hidden = !playing || (controlsHidden && !isIntroPrompt) || (!enabled && (!entryPosition || !portrait.matches));
    button.classList.toggle('landscape-toggle-intro', isIntroPrompt);
    toolbarButton.hidden = !enabled && !portrait.matches;
    button.textContent = toolbarButton.textContent = enabled ? '退出横屏' : '横屏';
    if (rotationChanged) window.dispatchEvent(new Event('resize'));
  };

  const setPlaying = (nextPlaying) => {
    if (playing === nextPlaying) return;
    playing = nextPlaying;
    controlsHidden = playing;
    if (!playing) {
      window.clearTimeout(timer);
      entryPosition = null;
    }
    sync();
    hideToolbar();
  };

  const toggleControls = () => {
    if (!playing) return;
    controlsHidden = !controlsHidden;
    sync();
    if (controlsHidden) hideToolbar();
  };

  const toggle = () => {
    window.clearTimeout(timer);
    entryPosition = null;
    enabled = !enabled;
    sync();
    hideToolbar();
    if (enabled) {
      enterFullscreen().then((entered) => {
        if (!entered || !enabled) return;
        fullscreenOwned = true;
        try {
          globalThis.screen?.orientation?.lock?.('landscape')?.catch?.(() => {});
        } catch {}
      });
    } else {
      try {
        globalThis.screen?.orientation?.unlock?.();
      } catch {}
      if (fullscreenOwned || getFullscreenElement()) {
        fullscreenOwned = false;
        exitFullscreen();
      }
    }
  };
  const onFullscreenChange = () => {
    if (!getFullscreenElement()) fullscreenOwned = false;
  };
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  }
  button.addEventListener('click', toggle);
  toolbarButton.addEventListener('click', toggle);
  portrait.addEventListener('change', sync);

  sync();
  if (portrait.matches) {
    timer = window.setTimeout(() => {
      entryPosition = 'corner';
      sync();
    }, 4000);
  }

  return { setPlaying, toggleControls };
}

export function isLandscapeRotated() {
  return document.body.classList.contains(ROTATED_CLASS);
}

export function canvasPoint(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return isLandscapeRotated()
    ? [clientY - rect.top, rect.right - clientX]
    : [clientX - rect.left, clientY - rect.top];
}
