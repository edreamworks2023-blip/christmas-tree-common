import * as THREE from 'three';

const POOL_SIZE = 600;

const BURST_VS = /* glsl */ `
uniform float u_pixelScale;

attribute vec3 aColor;
attribute float aSize;
attribute float aLife;

out vec3 v_color;
out float v_life;

void main() {
  v_color = aColor;
  v_life = aLife;
  if (aLife <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vec4 clip = projectionMatrix * mvPos;
  gl_Position = clip;
  float sz = aSize * u_pixelScale / max(clip.w, 0.1);
  gl_PointSize = clamp(sz * (0.4 + 0.8 * sin(aLife * 3.14159)), 0.0, 42.0);
}
`;

const BURST_FS = /* glsl */ `
in vec3 v_color;
in float v_life;

out vec4 fragColor;

void main() {
  if (v_life <= 0.001) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float rr = dot(p, p);
  if (rr > 1.0) discard;

  float rays = exp(-abs(p.x) * 20.0) * exp(-abs(p.y) * 2.5)
             + exp(-abs(p.y) * 20.0) * exp(-abs(p.x) * 2.5);
  float glow = 1.05 * exp(-rr * 18.0) + 0.24 * rays;
  float fade = pow(v_life, 0.75);

  fragColor = vec4(v_color * glow * fade, 1.0);
}
`;

export class SparkBurst {
  constructor() {
    this.positions = new Float32Array(POOL_SIZE * 3);
    this.velocities = new Float32Array(POOL_SIZE * 3);
    this.colors = new Float32Array(POOL_SIZE * 3);
    this.sizes = new Float32Array(POOL_SIZE);
    this.ages = new Float32Array(POOL_SIZE);
    this.maxAges = new Float32Array(POOL_SIZE);
    this.lives = new Float32Array(POOL_SIZE);
    this.cursor = 0;

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.geometry.setAttribute('aLife', new THREE.BufferAttribute(this.lives, 1));

    this.uniforms = {
      u_pixelScale: { value: 500 },
    };

    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.uniforms,
      vertexShader: BURST_VS,
      fragmentShader: BURST_FS,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  trigger(worldPos, sparkColors) {
    const count = 90;
    for (let i = 0; i < count; i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % POOL_SIZE;

      const i3 = idx * 3;
      this.positions[i3] = worldPos.x + (Math.random() - 0.5) * 0.25;
      this.positions[i3 + 1] = worldPos.y + (Math.random() - 0.5) * 0.25;
      this.positions[i3 + 2] = worldPos.z + (Math.random() - 0.5) * 0.25;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = 1.6 + Math.random() * 4.2;
      this.velocities[i3] = Math.sin(phi) * Math.cos(theta) * speed;
      this.velocities[i3 + 1] = Math.cos(phi) * speed * 0.85 + 0.85;
      this.velocities[i3 + 2] = Math.sin(phi) * Math.sin(theta) * speed;

      const c = sparkColors[i % sparkColors.length];
      this.colors[i3] = c[0];
      this.colors[i3 + 1] = c[1];
      this.colors[i3 + 2] = c[2];

      this.sizes[idx] = 0.20 + Math.random() * 0.34;
      this.ages[idx] = 0;
      this.maxAges[idx] = 0.75 + Math.random() * 0.85;
      this.lives[idx] = 1.0;
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aColor.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aLife.needsUpdate = true;
  }

  update(dt, pixelScale) {
    this.uniforms.u_pixelScale.value = pixelScale;
    let dirty = false;

    for (let i = 0; i < POOL_SIZE; i++) {
      if (this.lives[i] <= 0) continue;
      dirty = true;
      this.ages[i] += dt;
      const progress = this.ages[i] / this.maxAges[i];
      if (progress >= 1) {
        this.lives[i] = 0;
        continue;
      }
      this.lives[i] = 1.0 - progress;

      const i3 = i * 3;
      const drag = Math.exp(-dt * 2.1);
      this.velocities[i3] *= drag;
      this.velocities[i3 + 1] = this.velocities[i3 + 1] * drag - 0.75 * dt;
      this.velocities[i3 + 2] *= drag;

      this.positions[i3] += this.velocities[i3] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;
    }

    if (dirty) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.aLife.needsUpdate = true;
    }
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
