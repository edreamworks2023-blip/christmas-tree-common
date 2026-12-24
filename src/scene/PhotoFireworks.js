import * as THREE from 'three';

const DISTANCE = 8;
const FOV = 36;
const VIEW_HEIGHT = 2 * DISTANCE * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
const SHOT_SECONDS = 4.55;
const LAUNCH_SECONDS = 0.64;
const STAGGER_SECONDS = 1;
const PHOTO_CUTOFF = 1.2;
const SPARK_RAYS = 228;
const SPARK_TAIL = 6;

const CENTER_SLOT = [0.50, 0.50, 0.90, 0.82];
const PORTRAIT_SLOTS = {
  2: [[0.46, 0.285, 0.84, 0.39], [0.54, 0.715, 0.84, 0.39]],
  3: [[0.49, 0.50, 0.84, 0.265], [0.46, 0.20, 0.84, 0.265], [0.54, 0.79, 0.84, 0.265]],
};
const LANDSCAPE_SLOTS = {
  2: [[0.25, 0.50, 0.44, 0.80], [0.75, 0.50, 0.44, 0.80]],
  3: [[0.50, 0.50, 0.32, 0.78], [0.165, 0.47, 0.30, 0.78], [0.835, 0.53, 0.30, 0.78]],
};

const MOBILE_CENTER_SLOT = [0.50, 0.50, 0.92, 0.90];
const MOBILE_PORTRAIT_SLOTS = {
  2: [[0.49, 0.265, 0.90, 0.43], [0.51, 0.735, 0.90, 0.43]],
  3: [[0.50, 0.50, 0.90, 0.288], [0.49, 0.182, 0.90, 0.288], [0.51, 0.818, 0.90, 0.288]],
};
const MOBILE_LANDSCAPE_SLOTS = {
  2: [[0.25, 0.50, 0.453, 0.89], [0.75, 0.50, 0.453, 0.89]],
  3: [[0.50, 0.50, 0.32, 0.89], [0.164, 0.50, 0.302, 0.89], [0.836, 0.50, 0.302, 0.89]],
};
const MOBILE_GROUP_TAILS = [[], [1], [2], [1, 2], [1, 2, 1], [2, 1, 2]];

export function fireworkPhotoLayout(width, height, aspect, slot, slots = 1, mobile = false) {
  const compact = width / height < PHOTO_CUTOFF;
  const portrait = mobile ? MOBILE_PORTRAIT_SLOTS : PORTRAIT_SLOTS;
  const landscape = mobile ? MOBILE_LANDSCAPE_SLOTS : LANDSCAPE_SLOTS;
  const layout = compact ? portrait : landscape;
  const center = mobile ? MOBILE_CENTER_SLOT : CENTER_SLOT;
  const [x, y, widthRatio, heightRatio] = slots === 1 ? center : layout[slots][slot];
  const photoWidth = Math.min(width * widthRatio, height * heightRatio * aspect);
  return { x: width * x, y: height * y, width: photoWidth, height: photoWidth / aspect };
}

export function sampleFireworkImage(rgba, width, height) {
  const positions = [];
  const colors = [];
  const opacity = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const alpha = rgba[offset + 3] / 255;
      if (alpha < 0.08) continue;

      const u = (x + 0.5) / width - 0.5;
      const v = 0.5 - (y + 0.5) / height;
      const seed = Math.sin((offset + 1) * 12.9898) * 43758.5453;
      positions.push(u, v, seed - Math.floor(seed));
      colors.push(rgba[offset] / 255, rgba[offset + 1] / 255, rgba[offset + 2] / 255);
      opacity.push(alpha);
    }
  }
  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    opacity: new Float32Array(opacity),
    aspect: width / height,
    width,
    height,
  };
}

async function loadPhoto(dataUrl) {
  const image = new Image();
  if (/^https?:\/\//i.test(dataUrl)) image.crossOrigin = 'anonymous';
  image.src = dataUrl;
  await image.decode();

  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const ratio = Math.min(310 / Math.max(width, height), Math.sqrt(38000 / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const cloud = sampleFireworkImage(data, canvas.width, canvas.height);
  cloud.aspect = width / height;
  cloud.source = image;
  return cloud;
}

const PHOTO_VERTEX = /* glsl */ `
uniform float u_age;
uniform float u_size;
uniform float u_motion;
uniform float u_detail;
uniform vec2 u_extent;
attribute vec3 aColor;
attribute float aOpacity;
varying vec3 v_color;
varying float v_alpha;

void main() {
  float seed = position.z;
  float form = smoothstep(${LAUNCH_SECONDS}, 1.72, u_age);
  float release = smoothstep(3.20 + seed * 0.22, ${SHOT_SECONDS}, u_age);
  float burst = sin(form * 3.14159265);
  vec2 uv = position.xy;
  vec2 direction = normalize(uv + vec2(0.001));
  vec2 tremble = vec2(sin(seed * 73.0 + u_age * 3.0), cos(seed * 47.0 + u_age * 2.4));
  vec2 spread = uv * (mix(0.14, 1.0, form) + (0.28 * burst + 0.11 * release) * u_motion);
  spread += (direction * (seed - 0.35) * 0.12 * burst
    + tremble * (mix(0.003, 0.00045, u_detail) + 0.014 * release)) * u_motion;
  spread.y -= 0.06 * release * u_motion;
  float luma = dot(aColor, vec3(0.2126, 0.7152, 0.0722));
  float relief = (0.17 * luma + 0.045 * (seed - 0.5)) * mix(1.0, 0.10, u_detail)
    + 0.16 * burst * (seed - 0.5);
  vec3 p = vec3(spread * u_extent, relief * min(u_extent.x, u_extent.y));
  float turn = 0.15 * sin(u_age * 1.2) * u_motion * (1.0 - u_detail);
  p.xz = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p.xz;
  vec4 view = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * view;
  gl_PointSize = clamp(u_size * (${DISTANCE}.0 / -view.z) * (0.81 + 0.33 * seed), 1.0, 5.0);
  vec2 edgeUv = abs(uv);
  float edge = max(edgeUv.x, edgeUv.y) + 0.10 * min(edgeUv.x, edgeUv.y);
  v_alpha = aOpacity * smoothstep(${LAUNCH_SECONDS}, 1.24, u_age) * (1.0 - release) * mix(1.0, 0.52, u_detail);
  v_alpha *= 1.0 - smoothstep(0.37, 0.51, edge + 0.045 * (seed - 0.5));
  vec3 litColor = clamp(aColor * (1.08 + 0.12 * seed) + vec3(0.035), 0.0, 1.0);
  v_color = mix(litColor, aColor, u_detail);
}
`;

const SPARK_VERTEX = /* glsl */ `
uniform float u_age;
uniform float u_sparkSize;
uniform float u_motion;
uniform vec2 u_extent;
uniform vec2 u_sparkExtent;
uniform vec3 u_accent;
varying vec3 v_color;
varying float v_alpha;

void main() {
  float i = position.x;
  float tail = position.y;
  float seed = fract(sin(i * 17.483 + 0.5) * 47531.33);
  float cooling = fract(sin(i * 41.231 + 2.17) * 46271.71);
  float angle = i * 2.399963;
  float size = 1.0;
  vec3 p;
  if (u_age < ${LAUNCH_SECONDS}) {
    float trail = max(0.0, u_age - i * 0.013);
    float t = clamp(trail / ${LAUNCH_SECONDS}, 0.0, 1.0);
    p = vec3((1.0 - t) * 0.11 + sin(t * 5.0) * 0.024 * (1.0 - t),
      mix(-0.57, 0.0, 1.0 - pow(1.0 - t, 1.45)), (seed - 0.5) * 0.1);
    p.xy *= u_extent;
    v_alpha = (1.0 - i / 25.0) * step(i, 24.0) * step(tail, 0.0) * smoothstep(0.0, 0.08, trail);
    size = 2.0 - min(i, 25.0) * 0.032;
  } else {
    // 尾迹沿同一条飞行轨迹错时采样。火星受阻减速，随后略向下坠。
    float t = u_age - ${LAUNCH_SECONDS} - seed * 0.075 - tail * (0.22 + 0.15 * cooling);
    float flight = max(0.0, t);
    float radius = (1.0 - exp(-2.9 * flight)) * (0.57 + 0.39 * seed) * mix(0.70, 1.0, u_motion);
    float z = 1.0 - 2.0 * (i + 0.5) / ${SPARK_RAYS}.0;
    float planar = sqrt(max(0.0, 1.0 - z * z));
    p = vec3(vec2(cos(angle), sin(angle)) * planar, z * 0.26) * radius;
    p.y -= min(0.13, 0.026 * flight * flight) * u_motion;
    p.xy *= u_sparkExtent;

    float lifetime = 1.60 + 1.80 * cooling;
    float heat = 1.0 - smoothstep(0.23, lifetime, flight);
    vec2 photoDistance = abs(2.0 * p.xy / max(u_extent, vec2(0.001)));
    float outside = smoothstep(0.66, 1.02, max(photoDistance.x, photoDistance.y));
    float clearCenter = mix(1.0, mix(0.025, 1.0, outside), smoothstep(0.92, 1.84, u_age));
    v_alpha = smoothstep(0.0, 0.085, t) * heat * pow(1.0 - tail, 1.65) * clearCenter;
    v_alpha *= 0.86 + 0.14 * sin(i + u_age * 11.0);
    size = (0.65 + 0.74 * seed) * mix(1.0, 0.52, tail) * (0.53 + 0.47 * heat);
  }
  p.z *= min(u_sparkExtent.x, u_sparkExtent.y) * u_motion;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = clamp(size * u_sparkSize, 1.0, 6.0);
  float heatTint = 1.0 - smoothstep(0.85, 2.8, u_age);
  vec3 ember = mix(u_accent, vec3(1.0, 0.52, 0.23), 0.46);
  v_color = mix(ember, vec3(1.0, 0.94, 0.78), heatTint * (0.55 + seed * 0.45));
  v_alpha *= mix(0.4, 1.0, u_motion);
}
`;

const POINT_FRAGMENT = /* glsl */ `
varying vec3 v_color;
varying float v_alpha;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float alpha = v_alpha * (1.0 - smoothstep(0.25, 1.0, dot(p, p)));
  if (alpha < 0.008) discard;
  gl_FragColor = vec4(v_color, alpha);
}
`;

const PHOTO_PLANE_VERTEX = /* glsl */ `
varying vec2 v_uv;
void main() { v_uv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const DETAIL_FRAGMENT = /* glsl */ `
uniform sampler2D u_image;
uniform float u_detail;
varying vec2 v_uv;

void main() {
  vec4 photo = texture2D(u_image, v_uv);
  vec2 p = abs(v_uv * 2.0 - 1.0);
  float edge = 1.0 - smoothstep(0.68, 0.995, max(p.x, p.y) + 0.08 * min(p.x, p.y));
  float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  gl_FragColor = vec4(photo.rgb, photo.a * u_detail * edge * (0.90 + 0.08 * grain));
}
`;

class PhotoFirework {
  constructor() {
    this.shot = null;
    this.stage = new THREE.Group();
    this.stage.visible = false;

    this.uniforms = {
      u_age: { value: 0 },
      u_extent: { value: new THREE.Vector2() },
      u_size: { value: 2 },
      u_sparkSize: { value: 3 },
      u_sparkExtent: { value: new THREE.Vector2() },
      u_motion: { value: 1 },
      u_detail: { value: 0 },
      u_accent: { value: new THREE.Color() },
    };
    const pointMaterial = (vertexShader) => new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader: POINT_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.photo = new THREE.Points(new THREE.BufferGeometry(), pointMaterial(PHOTO_VERTEX));
    this.sparks = new THREE.Points(new THREE.BufferGeometry(), pointMaterial(SPARK_VERTEX));
    this.sparks.material.blending = THREE.AdditiveBlending;
    const sparks = new Float32Array(SPARK_RAYS * SPARK_TAIL * 3);
    for (let ray = 0; ray < SPARK_RAYS; ray++) {
      for (let tail = 0; tail < SPARK_TAIL; tail++) {
        const offset = (ray * SPARK_TAIL + tail) * 3;
        sparks[offset] = ray;
        sparks[offset + 1] = tail / SPARK_TAIL;
      }
    }
    this.sparks.geometry.setAttribute('position', new THREE.BufferAttribute(sparks, 3));
    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { u_age: this.uniforms.u_age },
      vertexShader: PHOTO_PLANE_VERTEX,
      fragmentShader: `
        uniform float u_age;
        varying vec2 v_uv;
        void main() {
          vec2 p = abs(v_uv * 2.0 - 1.0);
          float edge = 1.0 - smoothstep(0.56, 1.0, max(p.x, p.y) + 0.16 * min(p.x, p.y));
          float reveal = smoothstep(0.75, 1.5, u_age) * (1.0 - smoothstep(3.24, ${SHOT_SECONDS}, u_age));
          gl_FragColor = vec4(0.009, 0.013, 0.023, edge * reveal * 0.78);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }));
    // 定形后在粒子底下补回原图的细节，绽放和散落时只显示粒子。
    this.detail = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { u_detail: this.uniforms.u_detail, u_image: { value: null } },
      vertexShader: PHOTO_PLANE_VERTEX,
      fragmentShader: DETAIL_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }));
    this.detail.visible = false;
    this.photo.frustumCulled = false;
    this.sparks.frustumCulled = false;
    this.detail.renderOrder = 1;
    this.photo.renderOrder = 2;
    this.sparks.renderOrder = 3;
    this.stage.add(this.backdrop, this.detail, this.photo, this.sparks);
  }

  clear() {
    if (!this.shot) return;
    this.shot = null;
    this.stage.visible = false;
    this.photo.geometry.dispose();
    this.photo.geometry = new THREE.BufferGeometry();
    const image = this.detail.material.uniforms.u_image;
    image.value?.dispose();
    image.value = null;
    this.detail.visible = false;
  }

  start(cloud, reducedMotion) {
    this.uniforms.u_motion.value = reducedMotion ? 0 : 1;
    this.photo.geometry.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
    this.photo.geometry.setAttribute('aColor', new THREE.BufferAttribute(cloud.colors, 3));
    this.photo.geometry.setAttribute('aOpacity', new THREE.BufferAttribute(cloud.opacity, 1));
    if (cloud.source) {
      const texture = new THREE.Texture(cloud.source);
      texture.needsUpdate = true;
      this.detail.material.uniforms.u_image.value = texture;
    }
    this.shot = {
      age: 0,
      aspect: cloud.aspect,
      cols: cloud.width,
      rows: cloud.height,
      launched: false,
      bursted: false,
    };
  }

  update(dt, width, height, accent, slot, slots, mobile, onSound) {
    const shot = this.shot;
    if (!shot) return false;
    shot.age += dt;
    if (shot.age >= SHOT_SECONDS) {
      this.clear();
      return false;
    }
    const box = fireworkPhotoLayout(width, height, shot.aspect, slot, slots, mobile);
    const pan = width > 0 ? Math.max(-0.75, Math.min(0.75, (box.x / width - 0.5) * 1.5)) : 0;
    if (!shot.launched) {
      shot.launched = true;
      onSound?.('launch', { pan, big: slots === 1 });
    }
    if (shot.age >= LAUNCH_SECONDS && !shot.bursted) {
      shot.bursted = true;
      onSound?.('burst', { pan, big: slots === 1 });
    }
    const units = VIEW_HEIGHT / height;
    const compact = width / height < PHOTO_CUTOFF;
    const sparkHalfWidth = compact ? width / 2 : width / (2 * slots);
    const sparkHalfHeight = compact && slots > 1 ? height / (2 * slots) : height * 0.43;
    this.stage.position.set((box.x - width * 0.5) * units, (height * 0.5 - box.y) * units, 0);
    this.uniforms.u_extent.value.set(box.width * units, box.height * units);
    this.uniforms.u_sparkExtent.value.set(
      Math.min(box.x, width - box.x, sparkHalfWidth) * 0.94 * units,
      Math.min(Math.min(box.y, height - box.y) * 0.94, sparkHalfHeight) * units
    );
    this.uniforms.u_sparkSize.value = THREE.MathUtils.clamp(height / 240, 2.3, 4.6);
    this.uniforms.u_age.value = shot.age;
    this.uniforms.u_size.value = Math.max(1.15, Math.min(box.width / shot.cols, box.height / shot.rows) * 1.58);
    this.uniforms.u_accent.value.set(accent).convertLinearToSRGB();
    this.backdrop.scale.set(1.08 * box.width * units, 1.08 * box.height * units, 1);
    this.uniforms.u_detail.value = THREE.MathUtils.smoothstep(shot.age, 1.52, 2.02) *
      (1 - THREE.MathUtils.smoothstep(shot.age, 3.10, 3.62));
    this.detail.scale.set(box.width * units, box.height * units, 1);
    this.detail.visible = this.uniforms.u_detail.value > 0.001 && this.detail.material.uniforms.u_image.value !== null;
    this.stage.visible = true;
    return true;
  }

  dispose() {
    for (const mesh of [this.backdrop, this.detail, this.photo, this.sparks]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}

export class PhotoFireworks {
  constructor(
    onChange = () => {},
    decode = loadPhoto,
    playWithoutPhotos = complete => complete(),
    onSound = () => {}
  ) {
    this.onChange = onChange;
    this.decode = decode;
    this.playWithoutPhotos = playWithoutPhotos;
    this.onSound = onSound;
    this.run = null;
    this.slots = [];
    this.scene = new THREE.Scene();
    this.scene.visible = false;
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 30);
    this.camera.position.z = DISTANCE;
  }

  get playing() {
    return this.run !== null;
  }

  get hasPhotos() {
    return Boolean(this.run?.photos.length);
  }

  start(photos, reducedMotion = false, mobile = false) {
    if (this.playing) return false;
    const groupSizes = mobile ? [] : null;
    if (groupSizes) {
      for (let remaining = photos.length; remaining >= 6; remaining -= 6) groupSizes.push(1, 2, 3);
      groupSizes.push(...MOBILE_GROUP_TAILS[photos.length % 6]);
    }
    const count = groupSizes ? Math.max(0, ...groupSizes) : Math.min(3, Math.ceil(photos.length / 6));
    while (this.slots.length < count) {
      const firework = new PhotoFirework();
      this.slots.push(firework);
      this.scene.add(firework.stage);
    }
    const run = {
      photos: [...photos],
      slots: this.slots.slice(0, count),
      reducedMotion,
      index: 0,
      shown: 0,
      pending: [],
      groupSizes,
      group: null,
      loading: false,
      launchDelay: 0,
      plainStarted: false,
    };
    this.run = run;
    this.onChange(true);
    if (count) this._loadNext(run);
    return true;
  }

  stop(outcome = 'stopped') {
    if (!this.run) return;
    const { slots } = this.run;
    const completion = outcome === 'completed' ? { hadPhotos: this.hasPhotos } : undefined;
    this.run = null;
    this.scene.visible = false;
    for (const firework of slots) firework.clear();
    this.onChange(false, outcome === 'failed', completion);
  }

  async _loadNext(run) {
    run.loading = true;
    const size = run.groupSizes ? run.groupSizes.shift() : 1;
    while (this.run === run && run.pending.length < size && run.index < run.photos.length) {
      let cloud;
      try {
        cloud = await this.decode(run.photos[run.index++]);
      } catch {
        continue;
      }
      if (this.run !== run || !cloud.positions.length) continue;
      run.pending.push(cloud);
    }
    run.loading = false;
    if (this.run === run && !run.pending.length && !run.group && !this.scene.visible) {
      this.stop(run.shown > 0 ? 'completed' : 'failed');
    }
  }

  update(dt, ready, width, height, accent = '#ffcf87') {
    const run = this.run;
    if (!run || !ready) return;
    if (!this.hasPhotos) {
      if (!run.plainStarted) {
        run.plainStarted = true;
        this.playWithoutPhotos(() => {
          if (this.run === run) this.stop('completed');
        });
      }
      return;
    }

    const mobile = Boolean(run.groupSizes);
    if (mobile && !run.group && !run.loading && run.pending.length) {
      run.group = { photos: run.pending, size: run.pending.length };
      run.pending = [];
    }
    const count = run.group?.size ?? run.slots.length;
    const pending = mobile ? run.group?.photos : run.pending;
    run.launchDelay = Math.max(0, run.launchDelay - dt);
    if (pending?.length && run.launchDelay === 0) {
      const firework = run.slots.find((effect) => !effect.shot);
      if (firework) {
        firework.start(pending.shift(), run.reducedMotion);
        run.launchDelay = count > 1 ? STAGGER_SECONDS : 0;
        run.shown++;
      }
    }

    let visible = false;
    for (const [slot, firework] of run.slots.entries()) {
      if (firework.update(dt, width, height, accent, slot, count, mobile, this.onSound)) visible = true;
    }
    if (!visible && run.group && !run.group.photos.length) run.group = null;
    this.scene.visible = visible;
    if (visible && this.camera.aspect !== width / height) {
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    if (!run.loading && !run.pending.length && (mobile || count > 1 || !visible)) {
      if (run.index < run.photos.length) this._loadNext(run);
      else if (!visible && !run.group) this.stop(run.shown > 0 ? 'completed' : 'failed');
    }
  }

  dispose() {
    this.stop();
    for (const firework of this.slots) firework.dispose();
  }
}
