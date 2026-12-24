import assert from 'node:assert/strict';
import test from 'node:test';
import { CHRISTMAS_TRACKS } from '../src/config/tracks.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { PhotoFireworks, sampleFireworkImage } from '../src/scene/PhotoFireworks.js';
import { BlessingFinale } from '../src/ui/BlessingFinale.js';

function createAudioParam(initial = 0, logList = null) {
  const param = {
    value: initial,
    setValueAtTime(val, at) {
      param.value = val;
      logList?.push(['set', val, at]);
    },
    linearRampToValueAtTime(val, at) {
      param.value = val;
      logList?.push(['linear', val, at]);
    },
    exponentialRampToValueAtTime(val, at) {
      param.value = val;
      logList?.push(['exp', val, at]);
    },
    cancelScheduledValues() {},
  };
  return param;
}

function createFakeAudioContextClass(log) {
  return class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 1.0;
      this.sampleRate = 44100;
      this.destination = { kind: 'destination' };
      log.instances.push(this);
    }
    createGain() {
      return { gain: createAudioParam(1), connect() {} };
    }
    createOscillator() {
      const freqLog = [];
      const osc = {
        type: 'sine',
        frequency: createAudioParam(440, freqLog),
        connect() {},
        start() {
          log.oscillators.push({ type: osc.type, freqLog });
        },
        stop() {
          if (arguments.length === 0) log.forcedStops = (log.forcedStops || 0) + 1;
        },
      };
      return osc;
    }
    createBiquadFilter() {
      const filter = {
        type: 'lowpass',
        frequency: createAudioParam(1000),
        Q: createAudioParam(1),
        connect() {},
      };
      log.filters.push(filter);
      return filter;
    }
    createBufferSource() {
      const source = {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        start(when = 0) {
          log.buffersStarted++;
          log.bufferStarts?.push({ buffer: source.buffer, when, rate: source.playbackRate.value });
        },
        stop() {
          if (arguments.length === 0) log.forcedStops = (log.forcedStops || 0) + 1;
        },
      };
      return source;
    }
    createStereoPanner() {
      const panner = { pan: createAudioParam(0), connect() {} };
      log.panners?.push(panner);
      return panner;
    }
    createDynamicsCompressor() {
      return {
        threshold: createAudioParam(-10),
        knee: createAudioParam(16),
        ratio: createAudioParam(4),
        attack: createAudioParam(0.003),
        release: createAudioParam(0.18),
        connect() {},
      };
    }
    createBuffer(channels, length) {
      return { getChannelData: () => new Float32Array(length), numberOfChannels: channels, length };
    }
    async resume() {
      this.state = 'running';
      log.resumes++;
    }
    async suspend() {
      this.state = 'suspended';
      log.suspends++;
    }
    async close() {
      this.state = 'closed';
    }
  };
}

test('CHRISTMAS_TRACKS defines the 3 switchable tracks with exact tempos, sleighBell flags, and aligned bars', () => {
  assert.equal(CHRISTMAS_TRACKS.length, 3);
  assert.deepEqual(
    CHRISTMAS_TRACKS.map((t) => [t.tempoMs, t.sleighBell]),
    [
      [250, true],
      [360, false],
      [265, true],
    ]
  );
  assert.match(CHRISTMAS_TRACKS[0].name, /Jingle Bells Pop/);
  assert.match(CHRISTMAS_TRACKS[1].name, /Silent Night Starlight/);
  assert.match(CHRISTMAS_TRACKS[2].name, /We Wish You Swing/);

  for (const track of CHRISTMAS_TRACKS) {
    assert.equal(track.melody.length % 8, 0);
    const bars = track.melody.length / 8;
    assert.equal(track.chords.length, bars);
    assert.equal(track.bass.length, bars);
  }
});

test('SoundEngine schedules bell melody, warm pad + bass every 8 steps, 5800Hz sleigh shaker every 2 steps, and switches tracks', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const store = new Map();
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.localStorage;
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  const unlocked = await engine.unlock();
  assert.equal(unlocked, true);
  assert.equal(engine.isPlaying, true);
  assert.equal(engine.currentTrack.tempoMs, 250);

  // Step 0: melody (2 osc) + warm pad (3 triangle osc) + bass (2 osc) + sleigh shaker (1 noise)
  assert.equal(log.oscillators.length, 7);
  assert.equal(log.buffersStarted, 1);
  assert.ok(log.filters.some((f) => f.type === 'highpass' && f.frequency.value === 5800));

  // Step 1 (250ms): melody = 0 rest, odd step -> no shaker
  t.mock.timers.tick(250);
  assert.equal(log.buffersStarted, 1);

  // Step 2 (500ms): melody note (2 osc) + even step sleigh shaker (+1 noise)
  t.mock.timers.tick(250);
  assert.equal(log.buffersStarted, 2);
  assert.equal(log.oscillators.length, 9);

  // Switch to Silent Night Starlight (360ms, sleighBell: false)
  const track2 = await engine.nextTrack();
  assert.equal(track2.tempoMs, 360);
  assert.equal(track2.sleighBell, false);
  const bufBeforeTrack2Step2 = log.buffersStarted;
  t.mock.timers.tick(720); // steps 1 & 2
  assert.equal(log.buffersStarted, bufBeforeTrack2Step2);

  // Switch to We Wish You Swing (265ms, sleighBell: true)
  const track3 = await engine.nextTrack();
  assert.equal(track3.tempoMs, 265);
  assert.equal(track3.sleighBell, true);
  assert.equal(log.buffersStarted, bufBeforeTrack2Step2 + 1);
});

test('SoundEngine defaults to enabled on load and unified toggle controls both music and all 5 SFX', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());
  assert.equal(engine.enabled, true);

  await engine.unlock();
  assert.equal(engine.isPlaying, true);

  const countBeforeFirework = log.oscillators.length;
  engine.playSfx('firework');
  const fireworkOscs = log.oscillators.slice(countBeforeFirework);
  assert.equal(fireworkOscs.length, 7);
  assert.equal(fireworkOscs[0].type, 'sine');
  assert.equal(fireworkOscs[0].freqLog[0][1], 210);
  assert.equal(fireworkOscs[0].freqLog[1][1], 48);

  const countBeforeFlip = log.oscillators.length;
  engine.playSfx('flip');
  assert.equal(log.oscillators.length - countBeforeFlip, 4);

  const countBeforeExplode = log.oscillators.length;
  engine.playSfx('explode');
  assert.equal(log.oscillators.length - countBeforeExplode, 10);

  const countBeforeGather = log.oscillators.length;
  engine.playSfx('gather');
  assert.equal(log.oscillators.length - countBeforeGather, 8);

  const countBeforeTheme = log.oscillators.length;
  engine.playSfx('theme');
  assert.equal(log.oscillators.length - countBeforeTheme, 8);

  // Unified toggle off mutes BOTH background music and all SFX
  const afterMute = await engine.toggle();
  assert.equal(afterMute, false);
  assert.equal(engine.enabled, false);
  assert.equal(engine.isPlaying, false);

  const countMuted = log.oscillators.length;
  for (const type of ['flip', 'explode', 'gather', 'theme', 'firework']) {
    engine.playSfx(type);
  }
  engine.playSpark();
  assert.equal(log.oscillators.length, countMuted);

  // Unified toggle back on re-enables music and SFX
  const afterUnmute = await engine.toggle();
  assert.equal(afterUnmute, true);
  assert.equal(engine.enabled, true);
  assert.equal(engine.isPlaying, true);
  const countBeforeResumeFlip = log.oscillators.length;
  engine.playSfx('flip');
  assert.equal(log.oscillators.length - countBeforeResumeFlip, 4);

  // Page visibility suspend/resume
  await engine.setPageHidden(true);
  assert.equal(engine.isPlaying, false);
  assert.equal(log.suspends, 1);
  await engine.setPageHidden(false);
  assert.equal(engine.isPlaying, true);
});

test('SoundEngine no-ops gracefully when AudioContext is unavailable', async () => {
  const prevCtx = globalThis.AudioContext;
  const prevWebkit = globalThis.webkitAudioContext;
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  try {
    const engine = new SoundEngine();
    assert.equal(await engine.unlock(), false);
    engine.playSfx('firework');
    engine.playSpark();
    assert.equal(await engine.toggle(), false);
    engine.dispose();
  } finally {
    if (prevCtx) globalThis.AudioContext = prevCtx;
    if (prevWebkit) globalThis.webkitAudioContext = prevWebkit;
  }
});

test('PhotoFireworks emits launch once and burst once per photo with stereo pan', async (t) => {
  const frame = sampleFireworkImage(new Uint8ClampedArray([200, 150, 100, 255]), 1, 1);
  const events = [];
  const show = new PhotoFireworks(
    () => {},
    async () => frame,
    (done) => done(),
    (type, detail) => events.push({ type, ...detail })
  );
  t.after(() => show.dispose());

  show.start(['a']);
  await new Promise((r) => setImmediate(r));

  show.update(0.2, true, 1280, 720);
  show.update(0.2, true, 1280, 720);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'launch');

  show.update(0.4, true, 1280, 720);
  show.update(0.4, true, 1280, 720);
  assert.equal(events.length, 2);
  assert.equal(events[1].type, 'burst');
});

test('BlessingFinale emits launch, burst, and chime sound events in sync with fireworks', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const noop = () => {};
  let frame;
  globalThis.requestAnimationFrame = (render) => { frame = render; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });

  const ctx = {
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: () => ({ width: 30 }),
    getImageData: () => ({ data: [] }),
    setTransform: noop, clearRect: noop, fillRect: noop, fillText: noop, strokeText: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, drawImage: noop,
  };
  const canvas = { getContext: () => ctx, setAttribute: noop };
  globalThis.window = { innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false }) };
  globalThis.document = { createElement: () => canvas };

  const events = [];
  const finale = new BlessingFinale(
    canvas,
    () => ({ accent: '#ffd082', textColor: '#fff7e2' }),
    (type, detail) => events.push({ type, ...(detail || {}) })
  );
  finale.play({ fireworkText: '圣诞快乐' }, noop);

  for (let now = 0; frame && now <= 8000; now += 50) frame(now);

  assert.equal(events.filter((e) => e.type === 'launch').length, 7);
  assert.equal(events.filter((e) => e.type === 'burst').length, 7);
  assert.equal(events.filter((e) => e.type === 'chime').length, 1);
});

test('SoundEngine preloads real firework MP3 samples and plays stereo lift, burst, and delayed crackle', async (t) => {
  const fetched = [];
  const log = {
    instances: [],
    oscillators: [],
    filters: [],
    buffersStarted: 0,
    bufferStarts: [],
    panners: [],
    resumes: 0,
    suspends: 0,
  };
  const FakeAudio = createFakeAudioContextClass(log);
  FakeAudio.prototype.decodeAudioData = async function decode(arrayBuffer) {
    return { decodedFrom: new TextDecoder().decode(arrayBuffer) };
  };
  globalThis.AudioContext = FakeAudio;
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return {
      ok: true,
      async arrayBuffer() {
        return new TextEncoder().encode(url).buffer;
      },
    };
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.fetch;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  await engine.unlock();
  assert.equal(fetched.length, 0);
  await engine.preloadFireworkSamples();

  assert.equal(fetched.length, 9);
  assert.equal(engine.samples.lift.length, 3);
  assert.equal(engine.samples.burst.length, 2);
  assert.equal(engine.samples.burstSmall.length, 2);
  assert.equal(engine.samples.crackle.length, 1);
  assert.equal(engine.samples.crackleSmall.length, 1);

  const oscBefore = log.oscillators.length;
  const bufBefore = log.bufferStarts.length;

  assert.equal(engine.playFireworkEvent('launch', { pan: -0.5, big: true }) ?? true, true);
  assert.equal(log.oscillators.length, oscBefore);
  assert.equal(log.bufferStarts.length, bufBefore + 1);
  assert.match(log.bufferStarts.at(-1).buffer.decodedFrom, /lift[123]\.mp3$/);
  assert.equal(log.panners.at(-1).pan.value, -0.5);

  engine.playFireworkEvent('burst', { pan: 0.6, big: true });
  assert.equal(log.oscillators.length, oscBefore); // real samples skip synth fallback oscillator
  assert.equal(log.bufferStarts.length, bufBefore + 3); // burst + delayed crackle
  assert.match(log.bufferStarts.at(-2).buffer.decodedFrom, /burst[12]\.mp3$/);
  assert.match(log.bufferStarts.at(-1).buffer.decodedFrom, /crackle1\.mp3$/);
  assert.ok(log.bufferStarts.at(-1).when > log.bufferStarts.at(-2).when);
});

test('pending pre-gesture resume does not deadlock subsequent user-gesture toggle()', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  const BaseCtx = createFakeAudioContextClass(log);

  // Simulate Chromium/Safari autoplay policy: first pre-gesture resume() stays pending forever
  globalThis.AudioContext = class BlockingAudioContext extends BaseCtx {
    resume() {
      log.resumes++;
      if (log.resumes === 1) {
        return new Promise(() => {});
      }
      this.state = 'running';
      return Promise.resolve();
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());
  assert.equal(engine.enabled, true);
  assert.equal(engine.isPendingUnlock, true);
  assert.equal(engine.isPlaying, false);

  // Pre-gesture unlock hangs on the first resume() while context remains suspended
  engine.unlock();
  await Promise.resolve();
  assert.equal(log.resumes, 1);
  assert.equal(engine.ctx.state, 'suspended');
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, true);

  // User clicks #btn-sound -> toggle() calls unlock() again and must invoke resume(), not hang
  const playing = await engine.toggle();
  assert.equal(playing, true);
  assert.equal(log.resumes, 2);
  assert.equal(engine.ctx.state, 'running');
  assert.equal(engine.isPlaying, true);
  assert.equal(engine.isPendingUnlock, false);
  assert.ok(engine.musicTimer !== null);
  assert.ok(log.oscillators.length > 0);

  // Subsequent unlock() while already playing is a no-op without calling resume() again
  assert.equal(await engine.unlock(), true);
  assert.equal(log.resumes, 2);

  // Muting clears both isPlaying and isPendingUnlock
  assert.equal(await engine.toggle(), false);
  assert.equal(engine.enabled, false);
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, false);
});

test('deferStart waits for markSceneReady() before playing music even if unlocked early', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine({ deferStart: true });
  t.after(() => engine.dispose());

  // Early user tap unlocks AudioContext during loading without starting music yet
  const playingEarly = await engine.unlock({ fromGesture: true });
  assert.equal(playingEarly, false);
  assert.equal(engine.ctx.state, 'running');
  assert.equal(engine.isPlaying, false);
  assert.equal(log.oscillators.length, 0);

  // First rendered particle frame triggers markSceneReady() and starts playback immediately
  engine.markSceneReady();
  assert.equal(engine.isPlaying, true);
  assert.ok(log.oscillators.length > 0);
});

test('iOS unlock configures playback audioSession, resumes interrupted state, and falls back to silent HTML Audio on older iOS', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setMockNavigator = (value) => {
    Object.defineProperty(globalThis, 'navigator', {
      value,
      configurable: true,
      writable: true,
    });
  };
  t.after(() => {
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  // Part A: iOS 17+ with navigator.audioSession & interrupted Web Audio state
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, bufferStarts: [], resumes: 0, suspends: 0 };
  const BaseCtx = createFakeAudioContextClass(log);
  globalThis.AudioContext = class InterruptedIOSContext extends BaseCtx {
    constructor() {
      super();
      this.state = 'interrupted';
    }
  };
  const iosSession = { type: 'ambient' };
  setMockNavigator({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    audioSession: iosSession,
  });

  const engineA = new SoundEngine();
  t.after(() => engineA.dispose());

  // Pre-gesture unlock on iOS skips creating a dead locked AudioContext
  assert.equal(await engineA.unlock({ fromGesture: false }), false);
  assert.equal(log.instances.length, 0);

  // First gesture configures playback session (bypasses silent switch), primes buffer, and resumes interrupted state
  assert.equal(await engineA.unlock({ fromGesture: true }), true);
  assert.equal(iosSession.type, 'playback');
  assert.equal(log.instances.length, 1);
  assert.equal(log.resumes, 1);
  assert.ok(log.buffersStarted >= 1);
  assert.equal(engineA.ctx.state, 'running');
  assert.equal(engineA.isPlaying, true);

  // Part B: Older iOS (< 17) without navigator.audioSession uses silent HTML5 Audio fallback
  const htmlPlays = [];
  globalThis.Audio = class FakeIOSHtmlAudio {
    constructor(src) {
      this.src = src;
      this.playsInline = false;
      this.attrs = {};
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    play() {
      htmlPlays.push(this);
      return Promise.resolve();
    }
  };
  setMockNavigator({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  });

  const engineB = new SoundEngine();
  t.after(() => engineB.dispose());

  assert.equal(await engineB.unlock({ fromGesture: true }), true);
  assert.equal(htmlPlays.length, 1);
  assert.equal(htmlPlays[0].playsInline, true);
  assert.match(htmlPlays[0].src, /^data:audio\/wav;base64,/);
  assert.equal(engineB.isPlaying, true);
});
