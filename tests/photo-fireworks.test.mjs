import assert from 'node:assert/strict';
import test from 'node:test';
import { PhotoFireworks, fireworkPhotoLayout, sampleFireworkImage } from '../src/scene/PhotoFireworks.js';
import { Experience } from '../src/scene/Experience.js';
import { TreeParticles } from '../src/scene/TreeParticles.js';
import { THEMES } from '../src/config/themes.js';
import { Controls } from '../src/ui/Controls.js';

test('a single firework photo uses the center and most of the available viewport', () => {
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    for (const aspect of [0.45, 1, 1.8, 3]) {
      const box = fireworkPhotoLayout(width, height, aspect, 0);
      assert.equal(box.x, width / 2);
      assert.equal(box.y, height / 2);
      assert.ok(box.width >= Math.min(width * 0.88, height * 0.80 * aspect));
      assert.ok(Math.abs(box.width / box.height - aspect) < 1e-6);
    }
  }
});

test('large concurrent photos fit side by side on desktop and stack on portrait screens', () => {
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    for (const count of [2, 3]) {
      const boxes = Array.from({ length: count }, (_, index) => {
        const aspect = index === 1 ? 0.45 : 3;
        const { x, y, width: w, height: h } = fireworkPhotoLayout(width, height, aspect, index, count);
        const minWidth = width < height
          ? Math.min(width * 0.82, height * (count === 2 ? 0.38 : 0.26) * aspect)
          : Math.min(width * (count === 2 ? 0.42 : 0.29), height * 0.75 * aspect);
        assert.ok(w >= minWidth);
        assert.ok(Math.abs(w / h - aspect) < 1e-6);
        return { left: x - w * 0.54, right: x + w * 0.54, top: y - h * 0.54, bottom: y + h * 0.54 };
      });
      for (const [index, box] of boxes.entries()) {
        assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height);
        for (const other of boxes.slice(0, index)) {
          if (width < height) assert.ok(box.top >= other.bottom || box.bottom <= other.top);
          else assert.ok(box.left >= other.right || box.right <= other.left);
        }
      }
    }
  }
});

test('mobile photo groups use more screen area without overlapping in either orientation', () => {
  for (const [width, height] of [[390, 844], [844, 390]]) {
    for (const count of [1, 2, 3]) {
      for (const aspect of [0.45, 1, 3]) {
        const boxes = [];
        for (let slot = 0; slot < count; slot++) {
          const { x, y, width: w, height: h } = fireworkPhotoLayout(width, height, aspect, slot, count, true);
          const previous = fireworkPhotoLayout(width, height, aspect, slot, count);
          if (count === 1) assert.ok(w > previous.width);
          else assert.ok(w >= previous.width);
          const box = { left: x - w * 0.54, right: x + w * 0.54, top: y - h * 0.54, bottom: y + h * 0.54 };
          assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height);
          for (const other of boxes) {
            assert.ok(box.left >= other.right || box.right <= other.left ||
              box.top >= other.bottom || box.bottom <= other.top);
          }
          boxes.push(box);
        }
      }
    }
  }
});

test('particles keep the source colors and skip transparent pixels', () => {
  const cloud = sampleFireworkImage(new Uint8ClampedArray([
    20, 40, 80, 255, 255, 100, 0, 0, 90, 210, 255, 255,
  ]), 3, 1);
  assert.equal(cloud.positions.length, 6);
  assert.deepEqual(Array.from(cloud.colors), [20, 40, 80, 90, 210, 255].map(n => Math.fround(n / 255)));
  assert.ok(cloud.positions[0] < cloud.positions[3]);
});

test('fireworks play one photo at a time, skip failures and end after one pass', async () => {
  const events = [];
  const seen = [];
  const image = sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
  const show = new PhotoFireworks(active => events.push(active), async id => {
    seen.push(id);
    if (id === 'bad') throw Error('decode failed');
    return image;
  });
  assert.equal(show.start(['a', 'bad', 'b']), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['a']);
  show.update(10, false, 1280, 720);
  assert.deepEqual(seen, ['a']);
  show.update(10, true, 1280, 720);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['a', 'bad', 'b']);
  assert.equal(show.playing, true);
  show.update(10, true, 1280, 720);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(show.playing, false);
  assert.deepEqual(events, [true, false]);
  show.dispose();
});

test('photo count limits overlapping shots and each photo forms one second after the previous one', async () => {
  for (const [photoCount, limit] of [[6, 1], [7, 2], [12, 2], [13, 3]]) {
    const photos = Array.from({ length: photoCount }, (_, index) => String(index));
    const played = new Set();
    const show = new PhotoFireworks(() => {}, async (id) => {
      const frame = sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
      frame.source = { id };
      return frame;
    });
    show.start(photos);
    await new Promise(resolve => setImmediate(resolve));
    show.update(0.25, false, 390, 844);
    assert.equal(show.scene.visible, false);

    for (let frame = 0; show.playing && frame < 140; frame++) {
      show.update(0.25, true, 390, 844);
      const stages = show.scene.visible ? show.scene.children.filter(stage => stage.visible) : [];
      assert.ok(stages.length <= limit);
      if (frame <= 8) assert.equal(stages.length, Math.min(limit, 1 + Math.floor(frame / 4)));
      if (frame === 8) assert.deepEqual(stages.map(stage => stage.children[1].visible),
        [true, false, false].slice(0, limit));
      for (const stage of stages) played.add(stage.children[1].material.uniforms.u_image.value.image.id);
      await new Promise(resolve => setImmediate(resolve));
    }

    assert.equal(show.playing, false);
    assert.deepEqual([...played], photos);
    show.dispose();
  }
});

test('mobile shows alternate single, double and triple groups without repeating or losing photos', async (t) => {
  const photos = ['a', 'bad', 'b', 'c', 'd', 'e', 'f', 'g'];
  const show = new PhotoFireworks(() => {}, async (id) => {
    if (id === 'bad') throw new Error('Unreadable photo');
    const frame = sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
    frame.source = { id };
    return frame;
  });
  t.after(() => show.dispose());
  show.start(photos, false, true);

  const groups = [];
  let current = new Map();
  for (let frame = 0; show.playing && frame < 140; frame++) {
    await new Promise(resolve => setImmediate(resolve));
    const width = frame < 40 ? 390 : 844;
    show.update(0.25, true, width, width === 390 ? 844 : 390);
    const stages = show.scene.children.filter(stage => stage.visible);
    if (!stages.length && current.size) {
      groups.push([...current]);
      current = new Map();
    }
    for (const stage of stages) {
      const { id } = stage.children[1].material.uniforms.u_image.value.image;
      if (!current.has(id)) current.set(id, frame);
    }
  }

  assert.equal(show.playing, false);
  assert.deepEqual(groups.map(group => group.map(([id]) => id)), [['a'], ['b', 'c'], ['d', 'e', 'f'], ['g']]);
  for (const group of groups) {
    for (let index = 1; index < group.length; index++) {
      assert.equal(group[index][1] - group[index - 1][1], 4);
    }
  }
});

test('an empty photo show waits for the countdown, starts its finale once and can stop', () => {
  const events = [];
  const completions = [];
  const show = new PhotoFireworks(active => events.push(active), () => assert.fail('No photo should be decoded'),
    complete => completions.push(complete));
  assert.equal(show.start([]), true);
  show.update(0.5, false, 1280, 720);
  assert.equal(completions.length, 0);
  show.update(0.5, true, 1280, 720);
  show.update(0.5, true, 1280, 720);
  assert.equal(completions.length, 1);
  assert.equal(show.playing, true);
  assert.equal(show.scene.visible, false);
  show.stop();
  assert.equal(show.start([]), true);
  show.update(1, true, 1280, 720);
  completions[0]();
  assert.equal(show.playing, true);
  completions[1]();
  assert.equal(show.playing, false);
  assert.deepEqual(events, [true, false, true, false]);
  show.dispose();
});

test('stopping a show discards a photo that finishes decoding later', async () => {
  let finish;
  const show = new PhotoFireworks(() => {}, () => new Promise(resolve => { finish = resolve; }));
  show.start(['a']);
  show.stop();
  finish(sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(show.playing, false);
  assert.equal(show.scene.visible, false);
  show.dispose();
});

test('stopping an overlapping show clears visible shots and ignores a late decoded photo', async () => {
  let finish;
  const seen = [];
  const photo = id => ({
    ...sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1),
    source: { id },
  });
  const show = new PhotoFireworks(() => {}, async id => {
    seen.push(id);
    if (id === 'bad') throw Error('decode failed');
    if (id === 'slow') return new Promise(resolve => { finish = resolve; });
    return photo(id);
  });
  show.start(['first', 'bad', 'slow', 'a', 'b', 'c', 'd']);
  await new Promise(resolve => setImmediate(resolve));
  show.update(0.25, true, 390, 844);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['first', 'bad', 'slow']);
  assert.equal(show.scene.visible, true);
  show.stop();
  assert.ok(show.scene.children.every(stage => !stage.visible));

  show.start(['new']);
  finish(photo('slow'));
  await new Promise(resolve => setImmediate(resolve));
  show.update(0.25, true, 390, 844);
  const stages = show.scene.children.filter(stage => stage.visible);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].children[1].material.uniforms.u_image.value.image.id, 'new');
  show.dispose();
});

test('sharp image detail only contributes while the particles hold their photo shape', async () => {
  const frame = sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
  frame.source = { width: 720, height: 960 };
  const show = new PhotoFireworks(() => {}, async () => frame);
  show.start(['portrait']);
  await new Promise(resolve => setImmediate(resolve));
  const { detail } = show.slots[0];
  show.update(1.2, true, 1280, 720);
  assert.equal(detail.visible, false);
  show.update(1, true, 1280, 720);
  assert.equal(detail.visible, true);
  assert.equal(detail.material.uniforms.u_image.value.image, frame.source);
  let disposed = false;
  detail.material.uniforms.u_image.value.addEventListener('dispose', () => { disposed = true; });
  show.update(1.7, true, 1280, 720);
  assert.equal(detail.visible, false);
  show.stop();
  assert.equal(disposed, true);
  show.dispose();
});

test('unbound sparks have their own wider burst area and separate trail samples', async () => {
  const frame = sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
  frame.aspect = 3 / 4;
  const show = new PhotoFireworks(() => {}, async () => frame);
  show.start(['portrait']);
  await new Promise(resolve => setImmediate(resolve));
  show.update(1.20, true, 1440, 810);
  const { uniforms, sparks } = show.slots[0];
  const photo = uniforms.u_extent.value;
  const burst = uniforms.u_sparkExtent.value;
  assert.ok(burst.x > photo.x * 0.65 && burst.y > photo.y * 0.50);
  const trails = sparks.geometry.getAttribute('position');
  assert.equal(trails.count, 228 * 6);
  assert.equal(trails.getX(0), trails.getX(1));
  assert.ok(trails.getY(0) < trails.getY(1));
  show.update(0, true, 390, 844);
  assert.ok(burst.y > photo.y * 0.50 && burst.y < (2 * 8 * Math.tan(Math.PI / 10)) * 0.50);
  show.dispose();
});

test('a photo show waits for the tree and ends the particle countdown at three seconds', () => {
  let prepared = 0;
  let startArgs;
  const modes = [];
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'SCATTER',
    mobile: true,
    countdownElapsed: null,
    fireworkCountdown: false,
    photoWall: { items: [{ dataUrl: 'portrait' }] },
    photoFireworks: {
      hasPhotos: true,
      start(...args) { startArgs = args; return true; },
    },
    treeParticles: { prepareCountdown: () => prepared++ },
    setMode(mode) { this.mode = mode; modes.push(mode); this.cancelCountdown(); },
  });
  assert.equal(experience.startPhotoFireworks(), true);
  assert.deepEqual(startArgs, [['portrait'], false, true]);
  assert.equal(experience.fireworkCountdown, true);
  experience._advanceCountdown(0.8, false);
  assert.equal(prepared, 0);
  experience._advanceCountdown(0.1, true);
  assert.equal(prepared, 1);
  assert.equal(experience.countdownElapsed, 0);
  for (const expected of [1, 2]) {
    experience._advanceCountdown(1, true);
    assert.equal(experience.countdownElapsed, expected);
    assert.equal(experience.fireworkCountdown, true);
  }
  experience._advanceCountdown(1, true);
  assert.equal(experience.countdownElapsed, null);
  assert.equal(experience.fireworkCountdown, false);
  assert.deepEqual(modes, ['TREE']);

  experience.photoFireworks.hasPhotos = false;
  experience.startPhotoFireworks();
  experience._advanceCountdown(0, true);
  experience._advanceCountdown(3, true);
  assert.equal(experience.fireworkCountdown, true);
  experience._advanceCountdown(0.5, true);
  assert.equal(experience.fireworkCountdown, false);
});

test('the render path hides the tree during photo fireworks and restores it for posters and after the show', () => {
  const scenes = [];
  const experience = Object.assign(Object.create(Experience.prototype), {
    scene: {}, postScene: {}, photoScene: {},
    renderer: {
      setRenderTarget() {}, setClearColor() {}, clear() {}, clearDepth() {},
      render(scene) { scenes.push(scene); },
    },
    mainTarget: {},
    compositeMat: { uniforms: { u_scene: {}, u_bloom: {} } },
    quadMesh: {},
    ribbonMesh: { mesh: { visible: true } },
    treeParticles: new TreeParticles(THEMES.pinkGold),
    photoWall: { shouldRender: () => true },
    photoFireworks: { hasPhotos: true, scene: { visible: true } },
    fireworkCountdown: true,
  });
  experience._renderFrame();
  assert.equal(experience.treeParticles.starPoints.visible, true);

  experience.fireworkCountdown = false;
  scenes.length = 0;
  experience._renderFrame();
  assert.equal(experience.treeParticles.starPoints.visible, false);
  assert.equal(experience.treeParticles.starDepthPoints.visible, false);
  assert.equal(experience.treeParticles.uniforms.u_treeVisible.value, false);
  assert.equal(experience.treeParticles.bigSnowPoints.visible, true);
  assert.equal(experience.ribbonMesh.mesh.visible, false);
  assert.deepEqual(scenes, [experience.scene, experience.postScene, experience.photoFireworks.scene]);

  experience._renderFrame(false);
  assert.equal(experience.treeParticles.starPoints.visible, true);
  experience._renderFrame();
  assert.equal(experience.treeParticles.starPoints.visible, false);
  experience.photoFireworks.hasPhotos = false;
  experience.photoFireworks.scene.visible = false;
  experience._renderFrame();
  assert.equal(experience.treeParticles.uniforms.u_treeVisible.value, true);
  assert.equal(experience.ribbonMesh.mesh.visible, true);
  experience.treeParticles.dispose();
});

test('clearing the opening blessing leaves the photo countdown scheduled', () => {
  let cancelled = 0;
  const experience = { fireworkCountdown: true, cancelCountdown: () => cancelled++ };
  const controls = Object.assign(Object.create(Controls.prototype), {
    experience, finale: { cancel() {} }, poetryRunId: 0, poetryTimers: [],
  });
  controls.cancelIntroPoetry();
  assert.equal(cancelled, 0);
  experience.fireworkCountdown = false;
  controls.cancelIntroPoetry();
  assert.equal(cancelled, 1);
});
