import * as THREE from 'three';

const TAU = Math.PI * 2;
const HEIGHT = 9.5;
const BOTTOM = 0.88;
const TURNS = 4.85;
const BASE_R = 3.72;
const DIGIT_SAMPLES = 512;
const DIGIT_PATHS = [
  'M -30 -42 C -13 -62 31 -57 28 -31 C 27 -15 12 -7 -7 -5 C 15 -8 37 1 35 24 C 32 53 -9 60 -33 41',
  'M -34 -32 C -26 -58 27 -62 33 -33 C 39 -10 -3 9 -31 48 Q -2 43 34 48',
  'M -21 -25 Q -4 -34 8 -52 Q 3 -3 4 47',
];

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};

function createDigitTexture() {
  const data = new Float32Array(DIGIT_SAMPLES * DIGIT_PATHS.length * 4);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  DIGIT_PATHS.forEach((digit, row) => {
    path.setAttribute('d', digit);
    const length = path.getTotalLength();
    for (let i = 0; i < DIGIT_SAMPLES; i++) {
      const point = path.getPointAtLength(length * i / (DIGIT_SAMPLES - 1));
      const offset = (row * DIGIT_SAMPLES + i) * 4;
      data[offset] = point.x * 0.01;
      data[offset + 1] = -point.y * 0.01;
    }
  });
  const texture = new THREE.DataTexture(data, DIGIT_SAMPLES, DIGIT_PATHS.length, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

/** 确定性伪随机数生成器（xorshift32 + Box-Muller 正态分布） */
class RNG {
  constructor(seed = 2026) {
    this.s = seed | 0 || 1;
  }
  rand() {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x;
    return (x >>> 0) / 4294967296;
  }
  between(a, b) {
    return a + (b - a) * this.rand();
  }
  int(n) {
    return Math.floor(this.rand() * n);
  }
  normal(mean = 0, std = 1) {
    const u1 = Math.max(1e-7, this.rand());
    const u2 = this.rand();
    return mean + std * Math.sqrt(-2 * Math.log(u1)) * Math.cos(TAU * u2);
  }
  pick(arr, weights) {
    if (!weights) return arr[this.int(arr.length)];
    let r = this.rand();
    for (let i = 0; i < arr.length; i++) {
      r -= weights[i];
      if (r <= 0) return arr[i];
    }
    return arr[arr.length - 1];
  }
}

export function helixPoint(t, shift = 0) {
  const rem = Math.max(0, 1 - t);
  const r = BASE_R * Math.pow(rem, 0.90);
  const angle = TAU * TURNS * t + 0.35 + shift;
  const y = BOTTOM + (HEIGHT - BOTTOM) * t;
  return [r, angle, y];
}

export function ribbonWidth(t) {
  const rem = Math.max(0, 1 - t);
  const wave = 0.32 + 0.095 * Math.pow(Math.sin(t * TAU * 2.4 + 0.6), 2);
  return Math.min(wave * Math.sqrt(rem), (0.72 * (HEIGHT - BOTTOM) / 0.90) * rem);
}

const GRID_N = 1600;
const ARC_LUT = (() => {
  const lut = new Float64Array(GRID_N + 1);
  const [r0, a0, y0] = helixPoint(0);
  let last = [r0 * Math.cos(a0), y0, r0 * Math.sin(a0)];
  let acc = 0;
  for (let i = 1; i <= GRID_N; i++) {
    const [r, a, y] = helixPoint(i / GRID_N);
    const cur = [r * Math.cos(a), y, r * Math.sin(a)];
    acc += Math.hypot(cur[0] - last[0], cur[1] - last[1], cur[2] - last[2]);
    lut[i] = acc;
    last = cur;
  }
  return lut;
})();

function sampleArcT(rng, begin = 0, end = 1) {
  let lo = Math.max(0, Math.floor(begin * GRID_N));
  let hi = Math.min(GRID_N, Math.ceil(end * GRID_N));
  const v = rng.between(ARC_LUT[lo], ARC_LUT[hi]);
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (ARC_LUT[mid] < v) lo = mid;
    else hi = mid;
  }
  const denom = Math.max(1e-9, ARC_LUT[hi] - ARC_LUT[lo]);
  return clamp((lo + (v - ARC_LUT[lo]) / denom) / GRID_N, begin, end);
}

const VERTEX_SHADER = /* glsl */ `
uniform float u_time;
uniform float u_pixelScale;
uniform float u_sizeBoost;
uniform float u_scatter;
uniform float u_scatterTwist;
uniform float u_countdown;
uniform float u_countdownRestore;
uniform float u_slice;
uniform float u_sliceY;
uniform bool u_treeVisible;
uniform highp sampler2D u_digits;
uniform float u_intro;
uniform vec3 u_palette[5];
uniform vec3 u_skyAtmo;
uniform vec3 u_pulseOrigin;
uniform float u_pulseAge;
uniform float u_pulseStrength;

attribute vec3 aScatterPos;
attribute vec3 aColorSpec; // x: 主色调索引(0..4), y: 亮度增益, z: 辅助色混合权重
attribute float aSize;
attribute float aPhase;
attribute float aKind;
attribute float aSpeed;

out vec3 v_color;
out float v_phase;
out float v_speed;
out float v_rippleBoost;
flat out int v_kind;

vec2 rot2(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c) * v;
}

vec3 resolveRoleColor(float role, float secondaryBlend, float yPos) {
  int idx = int(clamp(floor(role + 0.5), 0.0, 4.0));
  vec3 c0 = u_palette[0];
  vec3 base = c0;
  if (idx == 1) base = u_palette[1];
  else if (idx == 2) base = u_palette[2];
  else if (idx == 3) base = u_palette[3];
  else if (idx == 4) base = u_palette[4];

  base = mix(base, c0, secondaryBlend * 0.45);
  float crown = smoothstep(7.4, 9.4, yPos);
  return mix(base, c0 * 1.18 + vec3(0.25, 0.16, 0.04), crown * 0.36);
}

void main() {
  int kind = int(aKind + 0.5);
  bool treeBody = kind == 1 || kind == 2 || kind == 3 || kind == 8 || kind == 11
    || (kind == 10 && position.y >= 0.4);
  if (!u_treeVisible && (treeBody || kind == 6)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec3 pTree = position;

  // 1. 树体模式动态（Y-up）
  if (kind == 5 || kind == 12) {
    pTree.y = mod(position.y - u_time * aSpeed + 38.0, 29.0) - 4.0;
    pTree.x += sin(u_time * 0.39 + aPhase) * 0.85;
    pTree.z += cos(u_time * 0.28 + aPhase * 0.81) * 0.48;
  } else if (kind == 1 || kind == 2 || kind == 3 || kind == 7 || kind == 8 || kind == 10 || kind == 11) {
    float spin = u_time * ((pTree.y < 0.40) ? 0.014 : 0.065);
    pTree.xz = rot2(pTree.xz, spin);
    float taper = clamp((9.50 - pTree.y) / 2.5, 0.0, 1.0);
    pTree.xz += 0.012 * taper * vec2(sin(u_time * 1.2 + aPhase), cos(u_time * 1.1 + aPhase));
  } else if (kind == 0 || kind == 13 || kind == 14) {
    pTree.xz = rot2(pTree.xz, u_time * 0.014);
    if (kind == 14) {
      pTree.y += 0.13 * sin(u_time * aSpeed + aPhase);
      pTree.xz += 0.18 * vec2(sin(u_time * 0.19 + aPhase), cos(u_time * 0.17 + aPhase));
    }
  }

  // 2. 开场自底向上螺旋生长动画
  float introFade = 1.0;
  float introLead = 0.0;
  float introScale = 1.0;

  if (u_intro < 0.999) {
    if (kind == 4 || kind == 5 || kind == 12) {
      introFade = smoothstep(0.0, 0.22, u_intro);
    } else if (kind == 0 || kind == 6 || kind == 7 || kind == 13 || kind == 14) {
      float floorP = smoothstep(0.0, 0.38, u_intro);
      if (floorP <= 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
      pTree.xz = rot2(pTree.xz * mix(0.06, 1.0, floorP), (1.0 - floorP) * 2.1);
      introFade = floorP;
      introScale = mix(0.45, 1.0, floorP);
    } else {
      float h = clamp((position.y - 0.5) / 9.2, 0.0, 1.0);
      float front = smoothstep(0.14, 0.78, u_intro);
      float appear = smoothstep(h - 0.07, h + 0.06, front * 1.07);
      if (appear <= 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
      pTree.xz = rot2(pTree.xz * mix(1.42, 1.0, appear), (1.0 - appear) * 1.9);
      pTree.y -= (1.0 - appear) * 0.35;
      introFade = appear;
      introScale = mix(0.35, 1.0, appear);
      introLead = sin(appear * 3.14159265) * 1.35 * (1.0 - smoothstep(0.76, 0.92, u_intro));
    }
  }

  // 仅树身粒子重组。数字随相机朝向排列，保留薄薄一层景深。
  float digitAmount = 0.0;
  float sparkle = 0.0;
  if (u_countdown >= 0.0 && treeBody) {
    float phase = min(u_countdown, 2.999);
    int digit = int(phase);
    float seed = fract(aPhase * 19.431 + aSpeed * 0.391);
    int sampleId = int(seed * ${DIGIT_SAMPLES}.0);
    sparkle = fract(aPhase * 37.127 + aSpeed * 5.391);
    float delay = 0.12 * sparkle;
    float fly = smoothstep(delay, delay + 0.56, fract(phase));
    vec2 stroke = texelFetch(u_digits, ivec2(sampleId, digit), 0).rg;
    if (digit > 0) {
      vec2 previous = texelFetch(u_digits, ivec2(sampleId, digit - 1), 0).rg;
      stroke = mix(previous, stroke, fly);
    }

    float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
    float scale = mix(5.55, 6.9, smoothstep(0.5, 1.3, aspect));
    float spreadRadius = 0.069 * sqrt(fract(aPhase * 77.75 + aSpeed * 56.33));
    vec2 spread = vec2(cos(aPhase * 12.4), sin(aPhase * 12.4)) * spreadRadius;
    vec3 target = vec3((stroke + spread) * scale, (seed - 0.5) * 0.7);
    target += vec3(cos(aPhase), sin(aPhase * 2.7), sin(aPhase * 1.8)) * sin(fly * 3.14159265) * 0.48;
    vec3 digitPos = vec3(0.0, 5.43, 0.0) + transpose(mat3(modelViewMatrix)) * target;
    digitAmount = (digit == 0 ? fly : 1.0) * (1.0 - u_countdownRestore);
    pTree = mix(pTree, digitPos, digitAmount);
  }

  // 3. 树 <-> 星云 平滑变形（u_scatter <= 0.001 时直接走快速路径跳过星云运算）
  vec3 p = pTree;
  float morph = 0.0;
  if (u_scatter > 0.001) {
    morph = smoothstep(0.0, 1.0, u_scatter);
    if (kind != 4 && kind != 5 && kind != 12) {
      // 星云散开态只保留 75% 粒子，兼顾通透美感与高帧率
      float scatterHash = fract(aPhase * 13.719 + float(kind) * 0.173);
      if (scatterHash > 0.75) {
        float keepFade = 1.0 - smoothstep(0.08, 0.55, morph);
        if (keepFade <= 0.001) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          return;
        }
        introFade *= keepFade;
        introScale *= mix(0.3, 1.0, keepFade);
      }
    }
    vec3 pScatter = aScatterPos;
    if (kind != 4 && kind != 5 && kind != 12) {
      float sSpin = u_time * 0.025 + aSpeed * 0.02;
      pScatter.xz = rot2(pScatter.xz, sSpin);
      pScatter.y += 0.18 * sin(u_time * 0.7 + aPhase);
    } else if (kind == 5 || kind == 12) {
      pScatter.y = pTree.y;
      pScatter.xz = pTree.xz;
    }
    p = mix(pTree, pScatter, morph);
    if (kind != 4 && kind != 5 && kind != 12) {
      float swirl = sin(morph * 3.14159265) * u_scatterTwist;
      float radialAtten = clamp(length(p.xz) * 0.16, 0.15, 1.45);
      p.xz = rot2(p.xz, swirl * radialAtten);
    }
  }

  // 4. 点击 / 捏合触发的 3D 星光脉冲波纹
  v_rippleBoost = introLead;
  if (u_pulseStrength > 0.001 && kind != 4 && kind != 5 && kind != 12) {
    vec3 diff = p - u_pulseOrigin;
    float dist = length(diff);
    float waveRadius = u_pulseAge * 13.0;
    float band = exp(-pow((dist - waveRadius) * 0.72, 2.0));
    float env = exp(-u_pulseAge * 1.45) * u_pulseStrength;
    float wave = band * env;
    vec3 pushDir = dist > 0.001 ? diff / dist : vec3(0.0, 1.0, 0.0);
    p += pushDir * wave * 0.36;
    v_rippleBoost += wave * 1.55;
  }

  // 4b. 丝带粒子同步流光脉冲
  if ((kind == 1 || kind == 2) && u_intro > 0.85 && morph < 0.85) {
    float hNorm = clamp((pTree.y - 0.55) / 9.2, 0.0, 1.0);
    float c1 = fract(u_time * 0.155);
    float c2 = fract(u_time * 0.155 + 0.5);
    float d1 = hNorm - c1;
    if (d1 > 0.5) d1 -= 1.0; else if (d1 < -0.5) d1 += 1.0;
    float d2 = hNorm - c2;
    if (d2 > 0.5) d2 -= 1.0; else if (d2 < -0.5) d2 += 1.0;
    float w1 = exp(-pow(d1 * (d1 > 0.0 ? 28.0 : 10.5), 2.0));
    float w2 = exp(-pow(d2 * (d2 > 0.0 ? 28.0 : 10.5), 2.0)) * 0.65;
    float cometBoost = (w1 + w2) * smoothstep(0.85, 1.0, u_intro) * (1.0 - smoothstep(0.15, 0.85, morph));
    v_rippleBoost += cometBoost * (kind == 2 ? 0.92 : 0.52);
  }

  // 5. 光刃切割：刀口附近粒子被推开，上半截抬起
  if (u_slice > 0.001) {
    float dy = p.y - u_sliceY;
    float near = exp(-dy * dy * 5.0);
    p.xz *= 1.0 + near * u_slice * 0.55;
    p.y += step(0.0, dy) * u_slice * 0.42;
    v_rippleBoost += near * u_slice * 2.6;
  }

  vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
  vec4 clip = projectionMatrix * mvPos;
  gl_Position = clip;

  float sz = aSize * u_pixelScale * u_sizeBoost * introScale / max(clip.w, 0.1);
  if (kind == 6) sz *= 1.0 + 0.11 * sin(u_time * 3.4 + aPhase);
  else if (kind == 0) sz *= 1.36;
  else if (kind == 13) sz *= 1.15;
  else if (kind == 1) sz *= 1.12;
  else if (kind == 5) sz *= 1.25;

  if (v_rippleBoost > 0.01) sz *= 1.0 + min(0.55, v_rippleBoost * 0.30);

  float maxSize = (kind == 6) ? 96.0
    : ((kind == 12) ? 52.0
    : ((kind == 5) ? 16.0
    : ((kind == 13) ? 10.0
    : ((kind == 11 || kind == 10) ? 24.0
    : ((kind == 4 || kind == 7) ? 9.0 : 12.0)))));
  gl_PointSize = clamp(sz, 1.5, maxSize);

  vec3 col = resolveRoleColor(aColorSpec.x, aColorSpec.z, p.y) * aColorSpec.y * introFade;

  // 利用 modelViewMatrix 第 2 列 + 第 4 列直接求轴心 clip.w，避免额外矩阵乘法
  vec4 axisClip = projectionMatrix * vec4(modelViewMatrix[3].xyz + modelViewMatrix[1].xyz * p.y, 1.0);
  float facing = clamp((axisClip.w - clip.w) / max(length(p.xz), 0.05), -1.0, 1.0);

  if (kind == 1 || kind == 2 || kind == 8) {
    col *= mix(0.48 + 0.52 * smoothstep(-0.65, 0.65, facing), 1.0, morph * 0.65);
  } else if (kind == 3 || kind == 11) {
    col *= mix(0.78 + 0.22 * smoothstep(-0.65, 0.65, facing), 1.0, morph * 0.65);
  }

  // 大气透视：远端粒子略暗并向主题夜空色调融合，增强空间纵深感
  if (kind != 4 && kind != 6) {
    float depthNorm = clamp((clip.w - 8.0) / 28.0, 0.0, 1.0);
    float depthAtten = mix(1.12, 0.72, depthNorm);
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 atmoTint = vec3(luma) * 0.82 + u_skyAtmo * 14.0;
    col = mix(col, atmoTint, depthNorm * 0.22) * depthAtten;
  }

  // 保留树脚内六圈光纹，外盘和画面底缘的星尘柔和渐暗。
  if (kind == 0 || kind == 13 || kind == 14 || kind == 7 || (kind == 10 && position.y < 0.4)) {
    float outer = smoothstep(6.8, 13.0, length(position.xz));
    float foreground = smoothstep(0.35, 1.0, -clip.y / max(clip.w, 0.1));
    col *= 1.0 - outer * (0.32 + 0.14 * foreground) * (1.0 - morph);
  }
  float digitLight = digitAmount * (1.0 - morph);
  if (digitLight > 0.0) {
    float glint = pow(sparkle, 8.0);
    vec3 gold = vec3(1.0, 0.81, 0.49);
    col = mix(col, gold * (0.18 + 3.0 * glint), digitLight);
    float digitSize = mix(2.25, 6.7, glint) * clamp(u_pixelScale / 850.0, 0.92, 1.40);
    gl_PointSize = mix(gl_PointSize, digitSize, digitLight);
    v_rippleBoost *= 1.0 - digitLight;
  }
  v_color = col;
  v_phase = aPhase;
  v_speed = aSpeed;
  v_kind = digitLight > 0.5 ? 1 : kind;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform float u_time;
uniform float u_densityNormalizer;
uniform vec3 u_starCore;

in vec3 v_color;
in float v_phase;
in float v_speed;
in float v_rippleBoost;
flat in int v_kind;

out vec4 fragColor;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float rr = dot(p, p);
  if (rr > 1.0) discard;

  float glow = 0.0;
  float gain = 0.46;
  float pulse = 0.84 + 0.16 * sin(u_time * (1.5 + v_speed) + v_phase * 7.2);

  // 高占比圆点粒子的快速合并路径（避免深层分支发散）
  if (v_kind <= 3 || v_kind == 8 || v_kind == 13 || v_kind == 14) {
    float expK = (v_kind == 2) ? 18.0 : ((v_kind == 0) ? 15.0 : 13.0);
    float haloK = (v_kind == 8) ? 0.045 : ((v_kind == 1) ? 0.035 : 0.018);
    glow = 0.92 * exp(-rr * expK) + haloK * exp(-rr * 2.8);
    if (v_kind == 1) gain = 0.34;
    else if (v_kind == 2) gain = 0.38;
    else if (v_kind == 3) gain = 0.42;
    else if (v_kind == 8) gain = 0.33;
    else if (v_kind == 13) gain = 0.72;
    else if (v_kind == 14) gain = 0.76;
  } else if (v_kind == 4) {
    glow = 0.90 * exp(-rr * 12.0) + 0.018 * exp(-rr * 3.0);
    pulse = 0.70 + 0.30 * pow(0.5 + 0.5 * sin(u_time * 2.3 + v_phase * 6.8), 3.0);
    gain = 1.05;
  } else if (v_kind == 5) {
    float a = v_phase * 1.9;
    vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
    float diamond = 1.0 - smoothstep(0.32, 0.63, abs(q.x) + 0.80 * abs(q.y));
    float shape = fract(v_phase * 3.34) > 0.82 ? diamond : exp(-rr * 9.0);
    glow = 0.60 * exp(-rr * 10.0) + 0.18 * shape;
    gain = 0.58;
  } else if (v_kind == 7 || v_kind == 10) {
    float sharp = (v_kind == 10) ? 30.0 : 24.0;
    float crossRay = exp(-abs(p.x) * sharp) * exp(-abs(p.y) * 2.6)
                   + exp(-abs(p.y) * sharp) * exp(-abs(p.x) * 2.6);
    glow = 1.05 * exp(-rr * (v_kind == 10 ? 35.0 : 25.0)) + (v_kind == 10 ? 0.20 : 0.075) * crossRay;
    if (v_kind == 10) {
      pulse = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(u_time * (1.4 + v_speed) + v_phase), 5.0);
      gain = 1.12;
    } else {
      gain = 0.88;
    }
  } else if (v_kind == 11) {
    glow = 0.95 * exp(-rr * 9.0) + 0.07 * exp(-rr * 2.7);
    pulse = 0.80 + 0.20 * sin(u_time * (1.1 + v_speed) + v_phase);
    gain = 0.80;
  } else if (v_kind == 12) {
    glow = 0.25 * (1.0 - smoothstep(0.55, 1.0, sqrt(rr))) + 0.18 * exp(-rr * 3.0);
    pulse = 0.95 + 0.05 * sin(u_time * 1.3 + v_phase);
    gain = 0.45;
  } else {
    glow = 0.95 * exp(-rr * 7.0) + 0.025 * exp(-rr * 2.0);
    pulse = 0.95 + 0.05 * sin(u_time * 1.3 + v_phase);
    gain = 0.75;
  }

  vec3 emission = v_color * glow;
  if (v_kind == 11) {
    emission += vec3(1.0, 0.94, 0.95) * 0.50 * exp(-rr * 40.0);
  }
  if (v_rippleBoost > 0.01) {
    emission += (u_starCore * 0.12 + v_color * 0.72) * glow * v_rippleBoost;
  }

  float normalization = (v_kind == 6) ? 1.0 : u_densityNormalizer;
  fragColor = vec4(emission * pulse * gain * normalization, 1.0);
}
`;

// 独立的树顶五角星 SDF 着色器（仅 1 个顶点，不拖累其余 8 万+ 粒子）
const STAR_OUTLINE = [
  [0, 1], [0.27038122, 0.37214782], [0.95105652, 0.30901699], [0.43748599, -0.14214782],
  [0.58778525, -0.80901699], [0, -0.46], [-0.58778525, -0.80901699], [-0.43748599, -0.14214782],
  [-0.95105652, 0.30901699], [-0.27038122, 0.37214782],
];
const STAR_SCATTER_HEIGHT = 5.1;
const STAR_UV_SCALE = 2.15;
const STAR_OUTLINE_SCALE = 0.83;
const STAR_PIXEL_LIMIT = 224;

const STAR_VS = /* glsl */ `
uniform float u_time;
uniform float u_pixelScale;
uniform float u_scatter;
uniform float u_intro;
uniform float u_countdownVisibility;

out float v_flash;

void main() {
  float morph = smoothstep(0.0, 1.0, u_scatter);
  vec3 p = mix(position, vec3(0.0, ${STAR_SCATTER_HEIGHT}, 0.0), morph);

  float starP = smoothstep(0.70, 0.92, u_intro) * u_countdownVisibility;
  v_flash = starP;
  if (starP <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float pop = starP * (1.0 + 0.34 * sin(starP * 3.14159265));
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  gl_Position = clip;
  float sz = 1.62 * ${STAR_UV_SCALE} * u_pixelScale * pop / max(clip.w, 0.1);
  gl_PointSize = clamp(sz, 2.0, ${STAR_PIXEL_LIMIT}.0);
}
`;

const STAR_FS = /* glsl */ `
uniform float u_time;
uniform vec3 u_starBody;
uniform vec3 u_starCore;
uniform bool u_depthOnly;

in float v_flash;
out vec4 fragColor;

float star5_sdf(vec2 p) {
  const vec2 v[10] = vec2[10](
    ${STAR_OUTLINE.map(([x, y]) => `vec2(${x.toFixed(8)}, ${y.toFixed(8)})`).join(',\n    ')}
  );
  p /= ${STAR_OUTLINE_SCALE};
  float d2 = 100.0;
  bool inside = false;
  for (int i = 0; i < 10; ++i) {
    vec2 a = v[i];
    vec2 b = v[(i + 1) % 10];
    vec2 e = b - a;
    vec2 w = p - a;
    vec2 nearest = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
    d2 = min(d2, dot(nearest, nearest));
    if ((a.y > p.y) != (b.y > p.y)) {
      float crossingX = a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y);
      if (p.x < crossingX) inside = !inside;
    }
  }
  return ${STAR_OUTLINE_SCALE} * sqrt(d2) * (inside ? -1.0 : 1.0);
}

void main() {
  if (v_flash <= 0.001) discard;
  vec2 pointCoord = gl_PointCoord * 2.0 - 1.0;
  vec2 p = vec2(pointCoord.x, -pointCoord.y) * ${STAR_UV_SCALE};
  float sd = star5_sdf(p) - 0.006;
  if (u_depthOnly) {
    if (sd > 0.0) discard;
    fragColor = vec4(0.0);
    return;
  }
  float aa = max(fwidth(sd), 0.006);
  float coverage = 1.0 - smoothstep(-aa, aa, sd);
  float center = exp(-dot(p, p) * 6.0);
  vec3 body = mix(u_starBody, u_starCore, center) * coverage;

  float r = length(p);
  float ang = atan(p.y, p.x);
  float raysPrimary = pow(abs(cos((ang - u_time * 0.12) * 2.0)), 18.0) * exp(-r * 1.45);
  float raysSecondary = pow(abs(cos((ang + u_time * 0.08 + 0.785398) * 2.0)), 26.0) * exp(-r * 1.95) * 0.58;
  float flare = exp(-abs(p.y) * 22.0) * exp(-abs(p.x) * 1.35) * (0.28 + 0.06 * sin(u_time * 2.3));
  float edgeFade = (1.0 - smoothstep(1.60, 2.10, r)) * (1.0 - smoothstep(1.70, 2.10, abs(p.x)));

  float halo = exp(-max(sd, 0.0) * 7.0) * (1.0 - coverage) * 0.34;
  vec3 glow = (u_starBody * 0.36 + vec3(0.14)) * halo;
  glow += (u_starCore * 0.11) * exp(-dot(p, p) * 3.0) * (1.0 - coverage);
  glow += (u_starBody * 0.24 + u_starCore * 0.08) * (raysPrimary + raysSecondary);
  glow += (u_starCore * 0.14 + u_starBody * 0.22) * flare;
  glow *= edgeFade;
  float pulse = (0.96 + 0.04 * sin(u_time * 1.7)) * v_flash;
  fragColor = vec4((body + glow) * pulse, 1.0);
}
`;

// 少数几片缓缓飘落的六瓣冰晶大雪花（独立点精灵，不增加主粒子着色器开销）
const BIG_SNOW_VS = /* glsl */ `
uniform float u_time;
uniform float u_pixelScale;
uniform float u_intro;

attribute float aSize;
attribute float aPhase;
attribute float aSpeed;
attribute float aSpin;

uniform float u_scatter;
out vec2 v_lightDir;
out float v_warmth;
out float v_defocus;
out float v_rot;
out float v_alpha;
out float v_phase;

void main() {
  vec3 p = position;
  float drift = u_time * 0.24 + sin(u_time * 0.19) * 0.7;
  p.y = mod(position.y - u_time * aSpeed + 30.0, 24.0) - 2.5;
  p.x = mod(position.x + drift * (0.6 + aSpeed * 0.3) + sin(u_time * 0.48 + aPhase) * 1.15 + 14.0, 28.0) - 14.0;
  p.z = position.z + cos(u_time * 0.36 + aPhase * 0.7) * 0.85;

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  gl_Position = clip;

  // 树冠近似为锥面，用相机空间的方向照亮面向树的一侧。
  float treeY = clamp(p.y, ${BOTTOM}, ${HEIGHT});
  float radius = ${BASE_R} * (1.0 - (treeY - ${BOTTOM}) / (${HEIGHT} - ${BOTTOM}));
  float gap = length(vec2(max(length(p.xz) - radius, 0.0), p.y - treeY));
  v_warmth = (1.0 - smoothstep(0.5, 7.0, gap)) * (1.0 - u_scatter)
    * smoothstep(0.4, 0.86, u_intro);
  vec3 toTree = mat3(modelViewMatrix) * (vec3(0.0, treeY, 0.0) - p);
  v_lightDir = toTree.xy / max(length(toTree.xy), 0.5);
  v_defocus = 1.0 - smoothstep(8.0, 13.0, clip.w);

  float wrapFade = smoothstep(-2.3, 0.4, p.y)
    * (1.0 - smoothstep(18.5, 21.3, p.y))
    * smoothstep(3.5, 7.5, clip.w);
  float introFade = smoothstep(0.18, 0.55, u_intro);
  v_alpha = wrapFade * introFade * (1.0 - smoothstep(12.5, 14.0, abs(p.x)));
  v_rot = aPhase + u_time * aSpin;
  v_phase = aPhase;

  gl_PointSize = clamp(aSize / max(clip.w, 0.1), 0.016, 0.078) * u_pixelScale;
}
`;

const BIG_SNOW_FS = /* glsl */ `
uniform float u_time;
uniform vec3 u_tint;

in vec2 v_lightDir;
in float v_warmth;
in float v_defocus;
in float v_rot;
in float v_alpha;
in float v_phase;
out vec4 fragColor;

float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

float snowflakeCrystal(vec2 q) {
  float r = length(q);
  float a = atan(q.y, q.x);
  const float SECTOR = 1.04719755;
  a = abs(mod(a + 0.5 * SECTOR, SECTOR) - 0.5 * SECTOR);
  vec2 w = r * vec2(cos(a), sin(a));

  // 同一片雪花的六条主轴共享分枝比例，枝梢逐渐收细。
  float growth = 0.5 + 0.5 * cos(v_phase * 3.0);
  vec2 branch = vec2(0.5, 0.8660254);
  vec2 base = vec2(0.34 + 0.06 * growth, 0.0);
  vec2 fork = base + branch * (0.14 + 0.035 * growth);
  float d = sdSeg(w, vec2(0.0), vec2(0.87, 0.0)) - mix(0.045, 0.016, r);
  d = min(d, sdSeg(w, vec2(0.17, 0.0), vec2(0.1275, 0.0736)) - 0.019);
  d = min(d, sdSeg(w, base, base + branch * (0.23 + 0.07 * growth)) - 0.024);
  d = min(d, sdSeg(w, fork, fork + vec2(0.10, 0.0)) - 0.013);
  d = min(d, sdSeg(w, vec2(0.58, 0.0), vec2(0.58, 0.0) + branch * (0.23 - 0.06 * growth)) - 0.021);
  d = min(d, sdSeg(w, vec2(0.73, 0.0), vec2(0.79, 0.104)) - 0.016);
  return d;
}

void main() {
  if (v_alpha <= 0.005) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r = length(uv);
  if (r > 1.0) discard;

  float c = cos(v_rot);
  float s = sin(v_rot);
  // 冰晶随风轻轻倾斜，反光沿晶面移动。
  float tilt = sin(v_phase + u_time * (0.58 + 0.15 * cos(v_phase)));
  vec2 q = mat2(c, -s, s, c) * uv;
  q.x /= 1.0 - 0.29 * tilt * tilt;

  float d = snowflakeCrystal(q);
  float aa = 0.65 * length(dFdx(q)) + 0.054 * v_defocus;
  float crystal = 1.0 - smoothstep(-aa, aa, d);
  float glint = 1.0 - smoothstep(0.0, 0.30, abs(dot(uv, vec2(0.8, -0.6)) - tilt));
  float halo = exp(-max(d, 0.0) * 21.0) * 0.12;
  float mask = 1.0 - smoothstep(0.90, 1.0, r);
  vec3 frost = mix(vec3(0.82, 0.93, 1.0), u_tint, 0.12);
  float facing = dot(vec2(uv.x, -uv.y), v_lightDir);
  float warm = v_warmth * smoothstep(-0.48, 0.52, facing);
  vec3 ice = mix(frost, vec3(1.0, 0.78, 0.43), warm);
  vec3 light = ice * (crystal * (0.55 + 0.30 * warm) + halo) + vec3(0.30 * crystal * glint);
  fragColor = vec4(light * mask * v_alpha * (1.0 - 0.24 * v_defocus), 1.0);
}
`;

export class TreeParticles {
  constructor(initialTheme) {
    this.particleCount = 0;
    this.group = new THREE.Group();
    this.geometry = new THREE.BufferGeometry();

    this.uniforms = {
      u_time: { value: 0 },
      u_pixelScale: { value: 500 },
      u_sizeBoost: { value: 1.14 },
      u_densityNormalizer: { value: 1.45 },
      u_scatter: { value: 0 },
      u_scatterTwist: { value: 1.35 },
      u_countdown: { value: -1 },
      u_countdownRestore: { value: 0 },
      u_slice: { value: 0 },
      u_sliceY: { value: 0 },
      u_treeVisible: { value: true },
      u_digits: { value: null },
      u_intro: { value: 0 },
      u_palette: {
        value: initialTheme.palette.map((c) => new THREE.Vector3(c[0], c[1], c[2])),
      },
      u_skyAtmo: { value: new THREE.Vector3(...initialTheme.skyGlow) },
      u_starCore: { value: new THREE.Vector3(...initialTheme.starCore) },
      u_pulseOrigin: { value: new THREE.Vector3(0, 4.6, 0) },
      u_pulseAge: { value: 10 },
      u_pulseStrength: { value: 0 },
    };

    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;

    // 独立五角星网格
    this.starGeometry = new THREE.BufferGeometry();
    this.starGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 9.93, 0], 3));
    this.starUniforms = {
      u_time: { value: 0 },
      u_pixelScale: { value: 500 },
      u_scatter: { value: 0 },
      u_intro: { value: 0 },
      u_countdownVisibility: { value: 1 },
      u_starBody: { value: new THREE.Vector3(...initialTheme.starBody) },
      u_starCore: { value: new THREE.Vector3(...initialTheme.starCore) },
      u_depthOnly: { value: false },
    };
    this.starMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.starUniforms,
      vertexShader: STAR_VS,
      fragmentShader: STAR_FS,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.starPoints = new THREE.Points(this.starGeometry, this.starMaterial);
    this.starPoints.frustumCulled = false;
    this._starHitPoint = new THREE.Vector3();
    // 照片场景先写入星体轮廓的深度，沿用主场景合成好的星光颜色。
    this.starDepthPoints = new THREE.Points(this.starGeometry, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { ...this.starUniforms, u_depthOnly: { value: true } },
      vertexShader: STAR_VS,
      fragmentShader: STAR_FS,
      colorWrite: false,
      depthWrite: true,
    }));
    this.starDepthPoints.frustumCulled = false;

    // 点缀夜空与前景的大六瓣冰晶雪花
    const bigRng = new RNG(992026);
    const bigCount = 19;
    const bigPos = new Float32Array(bigCount * 3);
    const bigSize = new Float32Array(bigCount);
    const bigPhase = new Float32Array(bigCount);
    const bigSpeed = new Float32Array(bigCount);
    const bigSpin = new Float32Array(bigCount);
    for (let i = 0; i < bigCount; i++) {
      bigPos[i * 3] = bigRng.between(-13.5, 13.5);
      bigPos[i * 3 + 1] = bigRng.between(-2.0, 21.5);
      bigPos[i * 3 + 2] = bigRng.between(-7.0, 10.5);
      bigSize[i] = bigRng.between(0.76, 1.40);
      bigPhase[i] = bigRng.between(0, TAU);
      bigSpeed[i] = bigRng.between(0.52, 0.98);
      bigSpin[i] = (bigRng.rand() < 0.5 ? -1 : 1) * bigRng.between(0.16, 0.40);
    }
    this.bigSnowGeometry = new THREE.BufferGeometry();
    this.bigSnowGeometry.setAttribute('position', new THREE.BufferAttribute(bigPos, 3));
    this.bigSnowGeometry.setAttribute('aSize', new THREE.BufferAttribute(bigSize, 1));
    this.bigSnowGeometry.setAttribute('aPhase', new THREE.BufferAttribute(bigPhase, 1));
    this.bigSnowGeometry.setAttribute('aSpeed', new THREE.BufferAttribute(bigSpeed, 1));
    this.bigSnowGeometry.setAttribute('aSpin', new THREE.BufferAttribute(bigSpin, 1));

    const p2 = initialTheme.palette[2];
    const tintMax = Math.max(1, p2[0], p2[1], p2[2]);
    this.bigSnowUniforms = {
      u_scatter: this.uniforms.u_scatter,
      u_time: { value: 0 },
      u_pixelScale: { value: 500 },
      u_intro: { value: 0 },
      u_tint: { value: new THREE.Vector3(p2[0] / tintMax, p2[1] / tintMax, p2[2] / tintMax) },
    };
    this.bigSnowMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.bigSnowUniforms,
      vertexShader: BIG_SNOW_VS,
      fragmentShader: BIG_SNOW_FS,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.bigSnowPoints = new THREE.Points(this.bigSnowGeometry, this.bigSnowMaterial);
    this.bigSnowPoints.frustumCulled = false;

    this.group.add(this.points);
    this.group.add(this.starPoints);
    this.group.add(this.bigSnowPoints);
  }

  rebuild(qualityScale, sizeBoost = 1.14) {
    const rng = new RNG(2026);
    const extra = new RNG(8202026);
    const positions = [];
    const scatterPositions = [];
    const colorSpecs = [];
    const sizes = [];
    const phases = [];
    const kinds = [];
    const speeds = [];

    const n = (base) => Math.max(1, Math.round(base * qualityScale));

    const makeScatter = (tx, ty, tz, kind, rGen) => {
      if (kind === 4 || kind === 5 || kind === 12) {
        return [tx, ty, tz];
      }
      const angle = Math.atan2(tz, tx) + rGen.normal(0, 0.65) + ty * 0.22;
      const baseR =
        kind === 0 || kind === 13 || kind === 14
          ? rGen.between(6.5, 19.5)
          : rGen.between(3.2, 13.8);
      const phi = rGen.between(-0.68, 0.78);
      const sy = 4.6 + Math.sin(phi) * baseR * 0.68 + rGen.normal(0, 0.45);
      const horiz = Math.cos(phi) * baseR;
      return [horiz * Math.cos(angle), sy, horiz * Math.sin(angle)];
    };

    const add = (x, y, z, role, gain, blend, size, kind, speed = 0, rGen = rng) => {
      positions.push(x, y, z);
      const [sx, sy, sz] = makeScatter(x, y, z, kind, rGen);
      scatterPositions.push(sx, sy, sz);
      colorSpecs.push(role, gain, blend);
      sizes.push(size);
      phases.push(rGen.between(0, TAU));
      kinds.push(kind);
      speeds.push(speed);
    };

    // 1. 银河底座 12 道波纹同心环
    const rings = [2, 2.7, 3.5, 4.4, 5.4, 6.5, 7.7, 9, 10.4, 11.9, 13.5, 15.3];
    const ringWeight = rings.map((r) => Math.pow(r, 0.8));
    const ringSum = ringWeight.reduce((a, b) => a + b, 0);
    const pickRing = () => {
      let r = rng.rand() * ringSum;
      for (let i = 0; i < rings.length; i++) {
        r -= ringWeight[i];
        if (r <= 0) return i;
      }
      return rings.length - 1;
    };

    for (let i = 0; i < n(65000); i++) {
      const base = rings[pickRing()];
      const a = rng.between(0, TAU);
      let r =
        base +
        0.075 * Math.sin(3 * a + base * 0.8) +
        0.04 * Math.sin(7 * a - base) +
        rng.normal(0, 0.10 + base * 0.016);
      const edge = smooth((r - 10.5) / 6.5);
      r += 0.10 * Math.pow(Math.max(0, r - 10), 2);
      const role = rng.pick([0, 1, 2], [0.46, 0.34, 0.20]);
      const gain = rng.between(0.45, 0.95) * (1 - edge);
      add(r * Math.cos(a), rng.normal(0.02, 0.04), r * Math.sin(a), role, gain, 0.25, rng.between(0.045, 0.095), 0);
    }

    // 2. 底座星云盘面与四条螺旋臂
    for (let i = 0; i < n(48000); i++) {
      let r = Math.sqrt(rng.between(4, 16.6 * 16.6));
      const a = rng.between(0, TAU);
      const edge = smooth((r - 10.5) / 6.5);
      r += 0.10 * Math.pow(Math.max(0, r - 10), 2);
      const role = rng.pick([0, 1, 3], [0.44, 0.32, 0.24]);
      const gain = rng.between(0.25, 0.72) * (1 - edge);
      add(r * Math.cos(a), rng.normal(0.01, 0.05), r * Math.sin(a), role, gain, 0.18, rng.between(0.044, 0.096), 0);
    }

    for (let i = 0; i < n(24000); i++) {
      const arm = rng.int(4);
      let r = rng.between(2.5, 16);
      const a = (arm * Math.PI) / 2 + r * 0.33 + rng.normal(0, 0.10);
      const f = rng.between(0.28, 0.80) * (1 - smooth((r - 10.5) / 6.5));
      r += 0.10 * Math.pow(Math.max(0, r - 10), 2);
      const role = arm === 1 ? 1 : 0;
      add(r * Math.cos(a), rng.normal(0.04, 0.035), r * Math.sin(a), role, f, 0.2, rng.between(0.05, 0.102), 0);
    }

    // 3. 底座星芒闪烁 + 中心光核
    for (let i = 0; i < n(4200); i++) {
      let r = Math.sqrt(rng.between(2.5 * 2.5, 16 * 16));
      const a = rng.between(0, TAU);
      const fade = 1 - smooth((r - 10.5) / 6.5);
      r += 0.10 * Math.pow(Math.max(0, r - 10), 2);
      const role = rng.pick([4, 0, 1], [0.45, 0.29, 0.26]);
      add(r * Math.cos(a), rng.between(0.03, 0.12), r * Math.sin(a), role, 1.15 * fade, 0.2, rng.between(0.094, 0.21), 7);
    }

    for (let i = 0; i < n(800); i++) {
      const r = Math.abs(rng.normal(0.20, 0.11));
      const a = rng.between(0, TAU);
      add(r * Math.cos(a), rng.normal(0.4, 0.18), r * Math.sin(a), 0, rng.between(0.9, 1.25), 0.1, rng.between(0.055, 0.11), 7);
    }
    add(0, 0.35, 0, 0, 0.55, 0.0, 1.45, 6);
    add(0, 0.39, 0, 0, 1.05, 0.2, 0.52, 6);

    // 4. 圣诞树主螺旋丝带粒子 (kind 1)
    for (let i = 0; i < n(50000); i++) {
      const t = sampleArcT(rng);
      const [r0, a0, y0] = helixPoint(t);
      const w = ribbonWidth(t);
      const across = rng.between(-1, 1);
      const meridian = across * w;
      const slope = (-0.9 * BASE_R) / (HEIGHT - BOTTOM) * Math.pow(Math.max(0.001, 1 - t), -0.1);
      const r = r0 + meridian * (-0.38) + rng.normal(0, 0.032 * Math.sqrt(1 - t) + 0.002);
      const a = a0 + rng.normal(0, 0.024);
      const y = y0 + meridian * (1.0 - slope * 0.04) + rng.normal(0, 0.025 * Math.sqrt(1 - t) + 0.002);
      const role = rng.pick([1, 0, 2], [0.56, 0.28, 0.16]);
      const gain = rng.between(0.48, 0.96) * (0.45 + 0.55 * smooth(t / 0.14));
      add(r * Math.cos(a), y, r * Math.sin(a), role, gain, 0.25, rng.between(0.045, 0.095), 1);
    }

    // 5. 螺旋亮边细丝 (kind 2)
    for (let i = 0; i < n(18000); i++) {
      const t = sampleArcT(rng);
      const [r0, a0, y0] = helixPoint(t);
      const w = ribbonWidth(t);
      const across = [-0.75, -0.28, 0.33, 0.78][rng.int(4)] + rng.normal(0, 0.11);
      const r = r0 - across * w * 0.38 + rng.normal(0, 0.022 * Math.sqrt(1 - t) + 0.001);
      const y = y0 + across * w + rng.normal(0, 0.017 * Math.sqrt(1 - t) + 0.001);
      const gain = rng.between(0.85, 1.15) * (0.40 + 0.60 * smooth(t / 0.12));
      add(r * Math.cos(a0), y, r * Math.sin(a0), 2, gain, 0.3, rng.between(0.048, 0.092), 2);
    }

    // 6. 垂落流苏粒子 (kind 8)
    for (let i = 0; i < n(20000); i++) {
      const t = sampleArcT(rng, 0, 0.94);
      const [r0, a0, y0] = helixPoint(t);
      const along = Math.pow(rng.rand(), 0.6);
      const drop = (0.28 + 0.42 * (1 - t)) * along;
      const r = r0 + drop * 0.20 + rng.normal(0, 0.12 * Math.sqrt(1 - t));
      const a = a0 + rng.normal(0, 0.023);
      const y = y0 - drop + rng.normal(0, 0.10 * Math.sqrt(1 - t));
      const role = rng.pick([1, 3, 0], [0.45, 0.40, 0.15]);
      add(r * Math.cos(a), y, r * Math.sin(a), role, rng.between(0.35, 0.85), 0.15, rng.between(0.042, 0.095), 8);
    }

    // 7. 树冠顶部对称副螺旋亮纹
    for (let i = 0; i < n(2000); i++) {
      const t = sampleArcT(rng, 0.81, 1);
      const [r0, a0, y0] = helixPoint(t, Math.PI);
      const w = ribbonWidth(t);
      const y = y0 + rng.between(-0.5, 0.5) * w;
      const r = r0 + rng.normal(0, 0.014 * Math.sqrt(1 - t));
      const gain = 0.85 * smooth((t - 0.81) / 0.075);
      add(r * Math.cos(a0), y, r * Math.sin(a0), 0, gain, 0.25, rng.between(0.048, 0.087), 2);
    }

    // 8. 树内体积填充 (kind 3)
    for (let i = 0; i < n(25000); i++) {
      const t = Math.pow(rng.rand(), 1.25) * 0.96;
      const [mr, , y] = helixPoint(t);
      const a = rng.between(0, TAU);
      const r = mr * Math.sqrt(rng.between(0.035, 1));
      const role = rng.pick([1, 3, 0], [0.46, 0.38, 0.16]);
      add(r * Math.cos(a), y, r * Math.sin(a), role, rng.between(0.32, 0.82), 0.15, rng.between(0.04, 0.096), 3);
    }

    // 9. 树体珠光装饰球 (kind 11)
    for (let i = 0; i < n(650); i++) {
      const t = Math.pow(rng.rand(), 1.45) * 0.93;
      const [mr, , y] = helixPoint(t);
      const a = rng.between(0, TAU);
      const r = mr * Math.sqrt(rng.between(0.04, 0.96));
      const role = rng.pick([2, 4, 1, 0], [0.33, 0.31, 0.28, 0.08]);
      const sz = rng.rand() < 0.055 ? rng.between(0.34, 0.44) : rng.between(0.16, 0.33);
      add(r * Math.cos(a), y, r * Math.sin(a), role, 1.15, 0.2, sz, 11, rng.between(0.15, 0.8));
    }

    // 10. 树身与底座十字闪烁星芒 (kind 10)
    for (let i = 0; i < n(160); i++) {
      const t = Math.pow(rng.rand(), 1.25) * 0.92;
      const [mr, , y] = helixPoint(t);
      const r = mr * rng.between(0.45, 1.03);
      const a = rng.between(0, TAU);
      const role = rng.pick([2, 4, 0]);
      add(r * Math.cos(a), y, r * Math.sin(a), role, 1.35, 0.25, rng.between(0.33, 0.60), 10, rng.between(0.2, 1.3));
    }

    for (let i = 0; i < n(140); i++) {
      const r = rng.between(3.5, 15);
      const a = rng.between(0, TAU);
      const role = rng.pick([4, 0, 1], [0.45, 0.30, 0.25]);
      add(r * Math.cos(a), rng.between(0.05, 0.18), r * Math.sin(a), role, 1.2, 0.2, rng.between(0.24, 0.48), 10, rng.between(0.2, 1.2));
    }

    // 11. 遥远背景星辰 (kind 4)
    for (let i = 0; i < n(14000); i++) {
      const role = rng.pick([0, 2, 1], [0.43, 0.32, 0.25]);
      add(
        rng.between(-45, 45),
        rng.between(-7, 33),
        rng.between(-45, 45),
        role,
        rng.between(0.45, 1.15),
        0.15,
        rng.between(0.09, 0.216),
        4
      );
    }

    // 12. 飘落雪花 (kind 5) 与前景柔焦光斑 (kind 12)
    for (let i = 0; i < n(3200); i++) {
      const role = rng.pick([0, 2, 1], [0.42, 0.32, 0.26]);
      add(
        rng.between(-18, 18),
        rng.between(-4, 27),
        rng.between(-18, 18),
        role,
        rng.between(0.68, 1.25),
        0.2,
        rng.between(0.1125, 0.275),
        5,
        rng.between(0.45, 1.15)
      );
    }

    for (let i = 0; i < n(65); i++) {
      const role = rng.pick([0, 2, 1], [0.42, 0.32, 0.26]);
      add(
        rng.between(-16, 16),
        rng.between(-3, 20),
        rng.between(-10, 12),
        role,
        0.26,
        0.15,
        rng.between(0.5, 1.12),
        12,
        rng.between(0.35, 0.85)
      );
    }

    // 13. 底座外圈补充星尘 (kind 13 / 14)
    for (let i = 0; i < n(10000); i++) {
      let r = Math.sqrt(extra.between(3.8 * 3.8, 16.5 * 16.5));
      const a = extra.between(0, TAU);
      const gain = extra.between(0.65, 1.15) * (1 - smooth((r - 10.5) / 6.5));
      r += 0.10 * Math.pow(Math.max(0, r - 10), 2);
      const role = extra.pick([4, 2, 1], [0.44, 0.30, 0.26]);
      add(r * Math.cos(a), extra.between(0.025, 0.10), r * Math.sin(a), role, gain, 0.2, extra.between(0.105, 0.22), 13, 0, extra);
    }

    for (let i = 0; i < n(4800); i++) {
      const r = Math.sqrt(extra.between(7 * 7, 22 * 22));
      const a = extra.between(0, TAU);
      const y = -Math.log(Math.max(1e-7, extra.rand())) + 0.08;
      const fade = (1 - smooth((r - 10) / 13)) * Math.exp(-y * 0.13);
      const role = extra.pick([0, 2, 1], [0.45, 0.30, 0.25]);
      add(r * Math.cos(a), y, r * Math.sin(a), role, fade * extra.between(0.38, 0.82), 0.15, extra.between(0.085, 0.205), 14, extra.between(0.2, 0.65), extra);
    }

    this.particleCount = positions.length / 3 + 1;
    this.uniforms.u_densityNormalizer.value = clamp(Math.pow(0.75 / qualityScale, 0.55), 0.75, 2.15);
    this.uniforms.u_sizeBoost.value = sizeBoost;

    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.geometry.setAttribute('aScatterPos', new THREE.Float32BufferAttribute(scatterPositions, 3));
    this.geometry.setAttribute('aColorSpec', new THREE.Float32BufferAttribute(colorSpecs, 3));
    this.geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
    this.geometry.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
    this.geometry.setAttribute('aKind', new THREE.Float32BufferAttribute(kinds, 1));
    this.geometry.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speeds, 1));
    this.geometry.computeBoundingSphere();

    return this.particleCount;
  }

  triggerPulse(worldPos) {
    this.uniforms.u_pulseOrigin.value.copy(worldPos);
    this.uniforms.u_pulseAge.value = 0;
    this.uniforms.u_pulseStrength.value = 1.0;
  }

  prepareCountdown() {
    this.uniforms.u_digits.value ??= createDigitTexture();
  }

  setTreeVisible(visible) {
    this.uniforms.u_treeVisible.value = visible;
    this.starPoints.visible = visible;
    this.starDepthPoints.visible = visible;
  }

  /* 光刃切割：从树顶扫到树底 */
  slice() {
    this._sliceDur = 1.9;
    this._sliceTime = 1.9;
  }

  update(dt, elapsed, pixelScale, scatterFactor, introProgress = 1, countdown = -1, countdownRestore = 0) {
    if (this._sliceTime > 0) {
      this._sliceTime = Math.max(0, this._sliceTime - dt);
      const k = 1 - this._sliceTime / this._sliceDur;
      this.uniforms.u_slice.value = Math.sin(Math.PI * Math.min(1, k * 1.3));
      this.uniforms.u_sliceY.value = 9.6 * (1.08 - k * 1.06);
    } else {
      this.uniforms.u_slice.value = 0;
    }
    this.uniforms.u_time.value = elapsed;
    this.uniforms.u_pixelScale.value = pixelScale;
    this.uniforms.u_scatter.value = scatterFactor;
    this.uniforms.u_intro.value = introProgress;
    this.uniforms.u_countdown.value = countdown;
    this.uniforms.u_countdownRestore.value = countdownRestore;

    this.starUniforms.u_time.value = elapsed;
    this.starUniforms.u_pixelScale.value = pixelScale;
    this.starUniforms.u_scatter.value = scatterFactor;
    this.starUniforms.u_intro.value = introProgress;
    this.starUniforms.u_countdownVisibility.value = 1 - smooth(countdown / 0.58) *
      (1 - smooth(scatterFactor)) * (1 - countdownRestore);

    this.bigSnowUniforms.u_time.value = elapsed;
    this.bigSnowUniforms.u_pixelScale.value = pixelScale;
    this.bigSnowUniforms.u_intro.value = introProgress;

    if (this.uniforms.u_pulseStrength.value > 0.001) {
      this.uniforms.u_pulseAge.value += dt;
      if (this.uniforms.u_pulseAge.value > 3.2) {
        this.uniforms.u_pulseStrength.value = 0;
      }
    }
  }

  setLerpedTheme(paletteVectors, starBody, starCore, skyGlow) {
    for (let i = 0; i < 5; i++) {
      this.uniforms.u_palette.value[i].copy(paletteVectors[i]);
    }
    if (skyGlow) {
      this.uniforms.u_skyAtmo.value.copy(skyGlow);
    }
    this.uniforms.u_starCore.value.copy(starCore);
    this.starUniforms.u_starBody.value.copy(starBody);
    this.starUniforms.u_starCore.value.copy(starCore);

    const p2 = paletteVectors[2];
    const tintMax = Math.max(1, p2.x, p2.y, p2.z);
    this.bigSnowUniforms.u_tint.value.set(p2.x / tintMax, p2.y / tintMax, p2.z / tintMax);
  }

  starBodyDepthAtNDC(camera, ndcX, ndcY, width, height, hardwarePointLimit) {
    const u = this.starUniforms;
    const reveal = smooth((u.u_intro.value - 0.70) / 0.22) * u.u_countdownVisibility.value;
    if (reveal <= 0.001) return Infinity;

    const star = this._starHitPoint.fromBufferAttribute(this.starGeometry.getAttribute('position'), 0);
    star.y = THREE.MathUtils.lerp(star.y, STAR_SCATTER_HEIGHT, smooth(u.u_scatter.value));
    camera.updateMatrixWorld();
    this.starPoints.localToWorld(star).applyMatrix4(camera.matrixWorldInverse);
    const depth = -star.z;
    if (depth < camera.near || depth > camera.far) return Infinity;

    star.applyMatrix4(camera.projectionMatrix);
    const pop = reveal * (1 + 0.34 * Math.sin(Math.PI * reveal));
    const pointSize = clamp(1.62 * STAR_UV_SCALE * u.u_pixelScale.value * pop / Math.max(depth, 0.1),
      2, Math.min(STAR_PIXEL_LIMIT, hardwarePointLimit));
    const units = STAR_UV_SCALE / (pointSize * STAR_OUTLINE_SCALE);
    const x = (ndcX - star.x) * width * units;
    const y = (ndcY - star.y) * height * units;
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return Infinity;

    // 与深度着色器共用星形顶点，星芒范围内仍可命中后方照片。
    let inside = false;
    for (let i = 0; i < STAR_OUTLINE.length; i++) {
      const [ax, ay] = STAR_OUTLINE[i];
      const [bx, by] = STAR_OUTLINE[(i + 1) % STAR_OUTLINE.length];
      if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
    }
    return inside ? depth : Infinity;
  }

  dispose() {
    this.uniforms.u_digits.value?.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.starGeometry.dispose();
    this.starMaterial.dispose();
    this.starDepthPoints.material.dispose();
    this.bigSnowGeometry.dispose();
    this.bigSnowMaterial.dispose();
  }
}
