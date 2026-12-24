import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasPoint, setupMobileLandscape } from '../src/ui/MobileLandscape.js';

test('the landscape prompt is visible at first and hides when it moves to the corner', (t) => {
  const { button, toolbarButton, classes } = mockPage(t);
  setupMobileLandscape(button, toolbarButton, false);
  assert.equal(button.hidden, true);
  assert.equal(toolbarButton.hidden, true);
  const controls = setupMobileLandscape(button, toolbarButton, true);
  controls.setPlaying(true);
  assert.equal(button.hidden, false);
  assert.ok(classes.has('playback-controls-hidden'));
  assert.ok(button.classList.contains('landscape-toggle-intro'));
  t.mock.timers.tick(3999);
  assert.equal(button.hidden, false);
  assert.ok(button.classList.contains('landscape-toggle-intro'));
  t.mock.timers.tick(1);
  assert.equal(button.hidden, true);
  assert.equal(button.classList.contains('landscape-toggle-intro'), false);
  controls.toggleControls();
  assert.equal(button.hidden, false);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.textContent, '退出横屏');
});

test('taps toggle the controls during playback in both orientations and playback ends with one menu', (t) => {
  const { button, toolbarButton, portrait, classes } = mockPage(t);
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 390 }) };
  const hideToolbar = t.mock.fn();
  const landscape = setupMobileLandscape(button, toolbarButton, true, hideToolbar);
  landscape.setPlaying(true);
  t.mock.timers.tick(4000);
  assert.equal(button.hidden, true);
  assert.equal(classes.has('playback-controls-hidden'), true);
  for (const isHidden of [false, true, false]) {
    landscape.toggleControls();
    assert.equal(button.hidden, isHidden);
    assert.equal(classes.has('playback-controls-hidden'), isHidden);
  }

  button.dispatchEvent(new Event('click'));
  assert.ok(classes.has('landscape-rotated'));
  assert.equal(button.textContent, '退出横屏');
  for (const isHidden of [true, false, true, false]) {
    landscape.toggleControls();
    assert.equal(button.hidden, isHidden);
    assert.equal(classes.has('playback-controls-hidden'), isHidden);
  }
  assert.equal(button.classList.contains('landscape-toggle-intro'), false);
  assert.deepEqual(canvasPoint(canvas, 310, 125), [125, 80]);

  portrait.matches = false;
  portrait.dispatchEvent(new Event('change'));
  assert.equal(classes.has('landscape-rotated'), false);
  assert.deepEqual(canvasPoint(canvas, 310, 125), [310, 125]);

  portrait.matches = true;
  portrait.dispatchEvent(new Event('change'));
  assert.ok(classes.has('landscape-rotated'));
  landscape.toggleControls();
  const collapsed = hideToolbar.mock.callCount();
  landscape.setPlaying(false);
  assert.equal(hideToolbar.mock.callCount(), collapsed + 1);
  assert.equal(button.hidden, true);
  assert.equal(classes.has('playback-controls-hidden'), false);
  landscape.toggleControls();
  assert.equal(button.hidden, true);
  assert.equal(classes.has('playback-controls-hidden'), false);
  assert.equal(toolbarButton.textContent, '退出横屏');
  toolbarButton.dispatchEvent(new Event('click'));
  assert.equal(classes.has('landscape-rotated'), false);
  assert.equal(button.hidden, true);
  assert.equal(toolbarButton.hidden, false);
  assert.equal(toolbarButton.textContent, '横屏');
  toolbarButton.dispatchEvent(new Event('click'));
  assert.ok(classes.has('landscape-rotated'));

  landscape.setPlaying(true);
  assert.equal(button.hidden, true);
  assert.equal(classes.has('playback-controls-hidden'), true);
  landscape.toggleControls();
  assert.equal(button.hidden, false);
  landscape.setPlaying(true);
  assert.equal(button.hidden, false);
});

test('a show finished in portrait moves the entry to settings even before the prompt timer ends', (t) => {
  const { button, toolbarButton } = mockPage(t);
  const landscape = setupMobileLandscape(button, toolbarButton, true);
  landscape.setPlaying(true);
  landscape.toggleControls();
  landscape.setPlaying(false);
  t.mock.timers.tick(4000);
  assert.equal(button.hidden, true);
  assert.equal(toolbarButton.hidden, false);
  landscape.toggleControls();
  assert.equal(button.hidden, true);
});

test('toggling landscape requests fullscreen and orientation lock when supported, and falls back cleanly otherwise', async (t) => {
  const { button, toolbarButton, classes } = mockPage(t);
  let lockedTo = null;
  let unlocked = 0;
  let entered = 0;
  let exited = 0;
  const docElement = {
    async requestFullscreen() {
      entered++;
      globalThis.document.fullscreenElement = docElement;
    },
  };
  globalThis.document.documentElement = docElement;
  globalThis.document.fullscreenEnabled = true;
  globalThis.document.exitFullscreen = async () => {
    exited++;
    globalThis.document.fullscreenElement = null;
  };
  globalThis.screen = {
    orientation: {
      async lock(mode) { lockedTo = mode; },
      unlock() { unlocked++; },
    },
  };
  t.after(() => { delete globalThis.screen; });

  setupMobileLandscape(button, toolbarButton, true);
  button.dispatchEvent(new Event('click'));
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(classes.has('landscape-rotated'));
  assert.equal(entered, 1);
  assert.equal(lockedTo, 'landscape');

  button.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(classes.has('landscape-rotated'), false);
  assert.equal(exited, 1);
  assert.equal(unlocked, 1);

  delete docElement.requestFullscreen;
  button.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.ok(classes.has('landscape-rotated'));
  assert.equal(entered, 1);
});

function makeButton() {
  const buttonClasses = new Set();
  return Object.assign(new EventTarget(), {
    hidden: true,
    textContent: '横屏',
    classList: {
      contains: name => buttonClasses.has(name),
      toggle(name, value) {
        if (value) buttonClasses.add(name);
        else buttonClasses.delete(name);
      },
    },
  });
}

function mockPage(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const portrait = Object.assign(new EventTarget(), { matches: true });
  const button = makeButton();
  const toolbarButton = makeButton();
  const classes = new Set();
  globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => portrait, setTimeout, clearTimeout });
  globalThis.document = {
    body: {
      classList: {
        contains: name => classes.has(name),
        toggle(name, value) {
          if (value) classes.add(name);
          else classes.delete(name);
        },
      },
    },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  return { button, toolbarButton, portrait, classes };
}
